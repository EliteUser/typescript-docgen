import type { TSInterfaceHeritage, TSType, TSTypeName } from "oxc-parser";

import type { DocgenConfig } from "../public/config";
import type { ParsedSource } from "../resolver/parser";
import type { ResolvedType } from "../resolver/resolver";
import type {
  DocHeritageReference,
  DocProperty,
  DocTypeReferenceTarget,
} from "../schema/doc-schema";
import type { ExtractionContext } from "./property-extractor";

import {
  applyTypeSubstitutionsToProperties,
  buildTypeSubstitutions,
  createGenericDocPolicy,
} from "../resolver/generic-substitution";
import { isIgnoredSourceTypeName } from "../resolver/ignored-types";
import { isExternalPath, normalizePath } from "../utils/path-utils";
import { offsetToLocation } from "../utils/source-location";
import { isKnownUtilityType, MAX_EXTRACTION_DEPTH } from "./property-extraction-policy";
import { hasUnresolvedExtraction } from "./property-extraction-result";
import { buildPropertiesFromSignatures, extractPropertiesFromType } from "./property-extractor";
import { buildTypeParams } from "./type-builder";

export type ExpandedDeclaration = {
  /**
   * Inherited properties first, then own properties, after generic substitution.
   */
  properties: DocProperty[];
  /**
   * Heritage clauses preserved instead of expanded.
   */
  references: DocHeritageReference[];
  /**
   * Names of properties that came from heritage clauses.
   */
  inheritedNames: Set<string>;
};

/**
 * Expands a resolved interface or alias into properties: inherited first, own declarations
 * override, generic arguments substituted. `usage` describes the site that applies `args`.
 */
export const expandDeclaration = (
  resolved: Pick<ResolvedType, "decl" | "declarations" | "parsed" | "filePath">,
  args: TSType[],
  usage: ExtractionContext,
): ExpandedDeclaration => {
  const { decl, parsed, filePath } = resolved;
  if (decl.type === "TSEnumDeclaration") {
    return { properties: [], references: [], inheritedNames: new Set() };
  }
  const declaration: ExtractionContext = {
    ...usage,
    parsed,
    filePath,
    genericPolicy:
      args.length === 0 ? createGenericDocPolicy(buildTypeParams(decl.typeParameters)) : undefined,
  };
  const substitutions = buildTypeSubstitutions({
    decl,
    args,
    usageParsed: usage.parsed,
    usageFilePath: usage.filePath,
    declarationParsed: parsed,
    declarationFilePath: filePath,
    config: usage.config,
    genericPolicy: usage.genericPolicy,
  });
  if (decl.type === "TSTypeAliasDeclaration") {
    const properties = extractPropertiesFromType(decl.typeAnnotation, declaration);
    if (hasUnresolvedExtraction(properties)) {
      usage.state.semanticFallbackRequired = true;
    }
    return {
      properties: applyTypeSubstitutionsToProperties({ properties, substitutions }),
      references: [],
      inheritedNames: new Set(),
    };
  }
  const interfaces = resolved.declarations.filter(
    (candidate) => candidate.type === "TSInterfaceDeclaration",
  );
  const ownProperties = buildPropertiesFromSignatures(
    interfaces.flatMap((candidate) => candidate.body.body),
    declaration,
  );
  const heritage = interfaces.flatMap((candidate) => candidate.extends ?? []);
  const inherited =
    heritage.length > 0
      ? resolveExtends(heritage, declaration)
      : { properties: [], references: [] };
  const ownNames = new Set(ownProperties.map((property) => property.name));
  const inheritedProperties = inherited.properties.filter(
    (property) => !ownNames.has(property.name),
  );
  return {
    properties: applyTypeSubstitutionsToProperties({
      properties: [...inheritedProperties, ...ownProperties],
      substitutions,
    }),
    references: inherited.references,
    inheritedNames: new Set(inheritedProperties.map((property) => property.name)),
  };
};

/**
 * Expands heritage clauses in order; the first inherited declaration of a property name wins.
 */
const resolveExtends = (
  heritage: TSInterfaceHeritage[],
  context: ExtractionContext,
): Pick<ExpandedDeclaration, "properties" | "references"> => {
  const { parsed, filePath, config, resolver, depth, state } = context;
  const properties: DocProperty[] = [];
  const references: DocHeritageReference[] = [];
  if (depth >= MAX_EXTRACTION_DEPTH) {
    return { properties, references };
  }
  const seen = new Set<string>();
  const addProperties = (additions: DocProperty[]): void => {
    for (const property of additions) {
      if (!seen.has(property.name)) {
        seen.add(property.name);
        properties.push(property);
      }
    }
  };
  const isIgnored = (name: string) =>
    isIgnoredSourceTypeName({ config, name, resolver, filePath, parsed });
  const referenceTarget = (typeName: string): DocTypeReferenceTarget | undefined => {
    const resolved = resolver.resolveTypeReference({
      typeName,
      fromFile: filePath,
      fromParsed: parsed,
    });
    return resolved && { name: resolved.decl.id.name, filePath: normalizePath(resolved.filePath) };
  };
  const nested: ExtractionContext = { ...context, depth: depth + 1 };

  for (const parent of heritage) {
    const name = resolveHeritageName(parent, parsed);
    const reference = (
      reason: DocHeritageReference["reason"],
      target?: DocTypeReferenceTarget,
    ): DocHeritageReference => ({
      name,
      reason,
      source: offsetToLocation({ parsed, offset: parent.expression.start, filePath }),
      ...(target ? { target } : {}),
    });

    if (parent.expression.type !== "Identifier") {
      references.push(reference(isIgnored(name) ? "ignored" : "unsupported"));
      continue;
    }
    if (isKnownUtilityType(name)) {
      const extracted = extractPropertiesFromType(
        {
          type: "TSTypeReference",
          typeName: parent.expression as TSTypeName,
          typeArguments: parent.typeArguments,
          start: parent.start,
          end: parent.end,
        },
        nested,
      );
      if (hasUnresolvedExtraction(extracted)) {
        state.semanticFallbackRequired = true;
      }
      addProperties(extracted);
      continue;
    }
    if (isIgnored(name)) {
      references.push(reference("ignored", referenceTarget(name)));
      continue;
    }
    const resolved = resolver.resolveType({
      typeName: name,
      fromFile: filePath,
      fromParsed: parsed,
    });
    if (!resolved) {
      const target = referenceTarget(name);
      references.push(reference(unexpandedHeritageReason(config, target), target));
      continue;
    }
    const expanded = expandDeclaration(resolved, parent.typeArguments?.params ?? [], nested);
    references.push(...expanded.references);
    addProperties(expanded.properties);
  }
  return { properties, references };
};

const resolveHeritageName = (parent: TSInterfaceHeritage, parsed: ParsedSource): string => {
  const expression = parent.expression;
  if (expression.type === "Identifier") {
    return expression.name;
  }
  return parsed.source.slice(expression.start, expression.end).trim() || "<unknown>";
};

const unexpandedHeritageReason = (
  config: DocgenConfig,
  target: DocTypeReferenceTarget | undefined,
): DocHeritageReference["reason"] => {
  if (!target || !isExternalPath(target.filePath)) {
    return "unresolved";
  }
  return config.externalTypes === "ignore" ? "ignored" : "externalReference";
};

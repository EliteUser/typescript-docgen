import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { ParsedSource } from "../resolver/parser";
import type { TypeResolver } from "../resolver/resolver";
import type { DocEntry, DocType } from "../schema/doc-schema";

import { someDocType } from "../model/doc-type-traversal";
import { createGenericDocPolicy } from "../resolver/generic-substitution";
import { findTypeDeclaration } from "../resolver/parser";
import { extractJSDocForNode } from "../utils/jsdoc";
import { filterEntryProperties } from "../utils/prop-filter";
import { offsetToLocation } from "../utils/source-location";
import { buildEnumMembers } from "./enum-builder";
import { expandDeclaration } from "./heritage-builder";
import {
  shouldExtractAliasProperties,
  shouldRequireAliasSemanticFallback,
} from "./property-extraction-policy";
import {
  createStaticExtractionState,
  filterUnresolvedExtractionProperties,
  hasUnresolvedExtraction,
  type StaticExtractionState,
} from "./property-extraction-result";
import { extractPropertiesFromType } from "./property-extractor";
import { buildDocType, buildTypeParams } from "./type-builder";
export type StaticResolutionStatus = "resolved" | "partial" | "semanticFallbackRequired" | "opaque";
type StaticDocEntryResult = {
  status: StaticResolutionStatus;
  entry: DocEntry | undefined;
  diagnostics: ResolverDiagnostic[];
};
type BuildDocEntryOptions = {
  parsed: ParsedSource;
  typeName: string;
  filePath: string;
  config: DocgenConfig;
  resolver: TypeResolver;
};

export const buildStaticDocEntry = (options: BuildDocEntryOptions): StaticDocEntryResult => {
  const { parsed, typeName, filePath, config, resolver } = options;
  const state = createStaticExtractionState();
  const entry = buildDocEntryInternal({ parsed, typeName, filePath, config, resolver, state });
  if (!entry) {
    return { status: "opaque", entry: undefined, diagnostics: state.diagnostics };
  }
  return { status: classifyStaticEntry(entry, state), entry, diagnostics: state.diagnostics };
};
const buildDocEntryInternal = (
  options: BuildDocEntryOptions & { state: StaticExtractionState },
): DocEntry | undefined => {
  const { parsed, typeName, filePath, config, resolver, state } = options;
  const found = findTypeDeclaration(parsed, typeName);
  if (!found) {
    return undefined;
  }
  const { decl, statementStart } = found;
  const jsdoc = extractJSDocForNode({
    parsed,
    nodeStart: statementStart,
    tagParsers: config.tags,
  });
  const source = offsetToLocation({ parsed, offset: decl.start, filePath });
  if (decl.type === "TSInterfaceDeclaration") {
    const { properties, inheritedNames, references } = expandDeclaration(
      { decl, declarations: found.declarations, parsed, filePath },
      [],
      { parsed, filePath, config, resolver, depth: 0, state },
    );
    const type: DocType = { kind: "object", properties };
    return filterEntryProperties({
      entry: {
        name: typeName,
        kind: "interface",
        description: jsdoc.description,
        tags: jsdoc.tags,
        typeParameters: buildTypeParams(decl.typeParameters),
        properties,
        type,
        source,
        ...(references.length > 0 ? { heritage: references } : {}),
      },
      config,
      rootFile: filePath,
      inheritedNames,
    });
  }
  if (decl.type === "TSTypeAliasDeclaration") {
    const typeParams = buildTypeParams(decl.typeParameters);
    const genericPolicy = createGenericDocPolicy(typeParams);
    const type = buildDocType({
      tsType: decl.typeAnnotation,
      parsed,
      filePath,
      config,
      genericPolicy,
    });
    let properties = type.kind === "object" ? type.properties : [];
    const shouldExtractProperties =
      type.kind !== "object" && shouldExtractAliasProperties(decl.typeAnnotation, config);
    if (shouldExtractProperties) {
      properties = extractPropertiesFromType(decl.typeAnnotation, {
        parsed,
        filePath,
        config,
        resolver,
        depth: 0,
        state,
        genericPolicy,
      });
    }
    if (
      type.kind !== "object" &&
      !shouldExtractProperties &&
      shouldRequireAliasSemanticFallback({
        tsType: decl.typeAnnotation,
        docType: type,
        config,
      })
    ) {
      state.semanticFallbackRequired = true;
    }
    if (hasUnresolvedExtraction(properties)) {
      state.semanticFallbackRequired = true;
    }
    properties = filterUnresolvedExtractionProperties(properties, config);
    return filterEntryProperties({
      entry: {
        name: typeName,
        kind: "typeAlias",
        description: jsdoc.description,
        tags: jsdoc.tags,
        typeParameters: typeParams,
        properties,
        type,
        source,
      },
      config,
      rootFile: filePath,
    });
  }
  if (decl.type === "TSEnumDeclaration") {
    const properties = buildEnumMembers({ decl, parsed, filePath, config });
    const memberTypes = properties.map((p) => p.type);
    const type: DocType =
      memberTypes.length > 0
        ? { kind: "union", members: memberTypes }
        : { kind: "intrinsic", name: "never" };
    return filterEntryProperties({
      entry: {
        name: typeName,
        kind: "enum",
        description: jsdoc.description,
        tags: jsdoc.tags,
        typeParameters: [],
        properties,
        type,
        source,
      },
      config,
      rootFile: filePath,
    });
  }
  return undefined;
};
const classifyStaticEntry = (
  entry: DocEntry,
  state: StaticExtractionState,
): StaticResolutionStatus => {
  if (state.semanticFallbackRequired) {
    return "semanticFallbackRequired";
  }
  if (entry.type.kind === "unresolved") {
    return "opaque";
  }
  if (
    [entry.type, ...entry.properties.map((property) => property.type)].some((type) =>
      someDocType(type, (candidate) => candidate.kind === "unresolved"),
    )
  ) {
    return "partial";
  }
  return "resolved";
};

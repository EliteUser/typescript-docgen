import type { TSSignature, TSType, TSTypeReference } from "oxc-parser";

import type { DocgenConfig } from "../public/config";
import type { GenericDocPolicy } from "../resolver/generic-substitution";
import type { ParsedSource } from "../resolver/parser";
import type { TypeResolver } from "../resolver/resolver";
import type { DocProperty } from "../schema/doc-schema";
import type { StaticExtractionState } from "./property-extraction-result";

import { mergeUnionProperties } from "../model/doc-type-utils";
import { isPresetSemanticFallbackType, isPresetTransparentType } from "../public/presets";
import { isIgnoredSourceTypeName } from "../resolver/ignored-types";
import { expandDeclaration } from "./heritage-builder";
import {
  isKnownUtilityType,
  isObjectLikeUnionType,
  isSemanticObjectBoundary,
  MAX_EXTRACTION_DEPTH,
} from "./property-extraction-policy";
import {
  buildUnresolvedExtractionProperty,
  isUnresolvedExtractionProperty,
  stopExtraction,
} from "./property-extraction-result";
import { buildStaticPropertiesFromSignatures } from "./static-property-builder";
import { buildDocType, resolveTypeName } from "./type-builder";
import { extractPropertiesFromUtilityType } from "./utility-property-extractor";

/**
 * Inputs shared by static property extraction inside one declaration's source.
 */
export type ExtractionContext = {
  parsed: ParsedSource;
  filePath: string;
  config: DocgenConfig;
  resolver: TypeResolver;
  depth: number;
  state: StaticExtractionState;
  /**
   * Generic policy of the declaration being extracted.
   */
  genericPolicy?: GenericDocPolicy;
};

export const buildPropertiesFromSignatures = (
  signatures: TSSignature[],
  context: Pick<ExtractionContext, "parsed" | "filePath" | "config" | "genericPolicy">,
): DocProperty[] => {
  const { parsed, filePath, config, genericPolicy } = context;
  return buildStaticPropertiesFromSignatures(signatures, {
    parsed,
    filePath,
    config,
    buildType: (tsType) => buildDocType({ tsType, parsed, filePath, config, genericPolicy }),
  });
};

export const extractPropertiesFromType = (
  tsType: TSType,
  context: ExtractionContext,
): DocProperty[] => {
  const { parsed, filePath, config, depth, state } = context;
  if (depth >= MAX_EXTRACTION_DEPTH || depth > config.maxDepth) {
    return stopExtraction(
      state,
      { parsed, filePath, start: tsType.start },
      "<max depth>",
      "maxDepth",
    );
  }
  if (tsType.type === "TSTypeLiteral") {
    return buildPropertiesFromSignatures(tsType.members, context);
  }
  if (tsType.type === "TSParenthesizedType") {
    return extractPropertiesFromType(tsType.typeAnnotation, context);
  }
  if (tsType.type === "TSIntersectionType") {
    const merged: DocProperty[] = [];
    for (const member of tsType.types) {
      for (const property of extractPropertiesFromType(member, context)) {
        const existing = merged.findIndex((candidate) => candidate.name === property.name);
        if (existing !== -1) {
          merged.splice(existing, 1);
        }
        merged.push(property);
      }
    }
    return merged;
  }
  if (tsType.type === "TSUnionType" && isObjectLikeUnionType(tsType)) {
    const merged: DocProperty[] = [];
    for (const member of tsType.types) {
      mergeUnionProperties(
        merged,
        extractPropertiesFromType(member, context).filter(
          (property) => !isUnresolvedExtractionProperty(property),
        ),
      );
    }
    if (config.analysis !== "static") {
      state.semanticFallbackRequired = true;
    }
    return merged;
  }
  if (tsType.type === "TSTypeReference") {
    return extractReferenceProperties(tsType, context);
  }
  if (isSemanticObjectBoundary(tsType)) {
    state.semanticFallbackRequired = true;
  }
  return [];
};

const extractReferenceProperties = (
  tsType: TSTypeReference,
  context: ExtractionContext,
): DocProperty[] => {
  const { parsed, filePath, config, resolver, depth, state } = context;
  const name = resolveTypeName(tsType.typeName);
  const args = tsType.typeArguments?.params ?? [];
  const utilityProps = extractPropertiesFromUtilityType(name, args, tsType, context);
  if (utilityProps) {
    return utilityProps;
  }
  if (isPresetTransparentType(config.presets, name)) {
    return args[0] ? extractPropertiesFromType(args[0], { ...context, depth: depth + 1 }) : [];
  }
  if (isKnownUtilityType(name)) {
    return [
      buildUnresolvedExtractionProperty(parsed.source.slice(tsType.start, tsType.end), {
        parsed,
        filePath,
        start: tsType.start,
      }),
    ];
  }
  if (config.analysis !== "static" && isPresetSemanticFallbackType(config.presets, name)) {
    state.semanticFallbackRequired = true;
    return [];
  }
  if (isIgnoredSourceTypeName({ config, name, resolver, filePath, parsed })) {
    return [];
  }
  const resolved = resolver.resolveType({ typeName: name, fromFile: filePath, fromParsed: parsed });
  return resolved
    ? expandDeclaration(resolved, args, { ...context, depth: depth + 1 }).properties
    : [];
};

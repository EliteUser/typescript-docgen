import type { TSLiteral, TSType } from "oxc-parser";

import type { DocProperty } from "../schema/doc-schema";
import type { ExtractionContext } from "./property-extractor";

import { offsetToLocation } from "../utils/source-location";
import { isUnsupportedKnownUtilityType, MAX_EXTRACTION_DEPTH } from "./property-extraction-policy";
import {
  buildUnresolvedExtractionProperty,
  createStaticExtractionState,
  hasUnresolvedExtraction,
  stopExtraction,
} from "./property-extraction-result";
import { extractPropertiesFromType } from "./property-extractor";
import { buildDocType, resolveTypeName } from "./type-builder";

/**
 * Evaluates a supported object utility type, or returns `undefined` when `name` is not one.
 */
export const extractPropertiesFromUtilityType = (
  name: string,
  args: TSType[],
  sourceType: TSType,
  context: ExtractionContext,
): DocProperty[] | undefined => {
  const { parsed, filePath, config, depth } = context;
  const site = { parsed, filePath, start: sourceType.start };
  const sourceText = parsed.source.slice(sourceType.start, sourceType.end);
  const unresolved = () => [buildUnresolvedExtractionProperty(sourceText, site)];
  const nested: ExtractionContext = { ...context, depth: depth + 1 };

  if (isUnsupportedKnownUtilityType(name)) {
    return stopExtraction(context.state, site, sourceText, "unsupportedUtility");
  }

  if (name === "NonNullable") {
    return args.length < 1 ? unresolved() : extractPropertiesFromType(args[0], nested);
  }

  if (name === "Pick" || name === "Omit") {
    if (args.length < 2) {
      return unresolved();
    }
    const baseProps = extractPropertiesFromType(args[0], nested);
    if (hasUnresolvedExtraction(baseProps)) {
      return unresolved();
    }
    const keys = extractStringKeys(args[1], nested);
    if (!keys) {
      return unresolved();
    }
    return baseProps.filter((prop) => keys.has(prop.name) === (name === "Pick"));
  }

  if (name === "Partial" || name === "Required" || name === "Readonly") {
    if (args.length < 1) {
      return unresolved();
    }
    const baseProps = extractPropertiesFromType(args[0], nested);
    if (hasUnresolvedExtraction(baseProps)) {
      return baseProps;
    }
    return baseProps.map((prop) => ({
      ...prop,
      optional: name === "Partial" ? true : name === "Required" ? false : prop.optional,
      readonly: name === "Readonly" ? true : prop.readonly,
    }));
  }

  if (name === "Record") {
    if (args.length < 2) {
      return unresolved();
    }
    const keys = extractStringKeys(args[0], nested);
    const type = buildDocType({
      tsType: args[1],
      parsed,
      filePath,
      config,
      genericPolicy: context.genericPolicy,
    });
    const source = offsetToLocation({ parsed, offset: sourceType.start, filePath });
    return (keys ? [...keys].sort() : ["[key: string]"]).map((key) => ({
      name: key,
      type,
      optional: false,
      readonly: false,
      description: "",
      tags: {},
      defaultValue: undefined,
      source,
    }));
  }

  return undefined;
};

const extractStringKeys = (tsType: TSType, context: ExtractionContext): Set<string> | undefined => {
  const { parsed, filePath, resolver, depth } = context;
  if (depth >= MAX_EXTRACTION_DEPTH) {
    return undefined;
  }
  const nested: ExtractionContext = { ...context, depth: depth + 1 };

  if (tsType.type === "TSLiteralType") {
    const key = extractLiteralKey(tsType.literal);
    return key === undefined ? undefined : new Set([key]);
  }

  if (tsType.type === "TSUnionType") {
    const keys = new Set<string>();
    for (const member of tsType.types) {
      const memberKeys = extractStringKeys(member, nested);
      if (!memberKeys) {
        return undefined;
      }
      for (const key of memberKeys) {
        keys.add(key);
      }
    }
    return keys;
  }

  if (tsType.type === "TSParenthesizedType") {
    return extractStringKeys(tsType.typeAnnotation, context);
  }

  if (tsType.type === "TSTypeReference") {
    const resolved = resolver.resolveType({
      typeName: resolveTypeName(tsType.typeName),
      fromFile: filePath,
      fromParsed: parsed,
    });
    if (!resolved || resolved.decl.type !== "TSTypeAliasDeclaration") {
      return undefined;
    }
    return extractStringKeys(resolved.decl.typeAnnotation, {
      ...nested,
      parsed: resolved.parsed,
      filePath: resolved.filePath,
    });
  }

  if (tsType.type === "TSTypeOperator" && tsType.operator === "keyof") {
    // Key evaluation must not flag fallback or report diagnostics for the documented entry.
    const props = extractPropertiesFromType(tsType.typeAnnotation, {
      ...nested,
      state: createStaticExtractionState(),
      genericPolicy: undefined,
    });
    return hasUnresolvedExtraction(props) ? undefined : new Set(props.map((prop) => prop.name));
  }

  return undefined;
};

const extractLiteralKey = (literal: TSLiteral): string | undefined => {
  if (literal.type !== "Literal") {
    return undefined;
  }
  const value = literal.value;
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
};

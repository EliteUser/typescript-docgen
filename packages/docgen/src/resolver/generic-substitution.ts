import type { TSInterfaceDeclaration, TSType, TSTypeAliasDeclaration } from "oxc-parser";

import type { DocgenConfig } from "../public/config";
import type { DocProperty, DocType, DocTypeParam } from "../schema/doc-schema";
import type { ParsedSource } from "./parser";

import { buildDocType } from "../builders/type-builder";
import { mapDocTypeChildren } from "../model/doc-type-traversal";

/**
 * Display types for unapplied type parameters: each parameter's constraint, else its default.
 */
export type GenericDocPolicy = ReadonlyMap<string, DocType>;
export const createGenericDocPolicy = (typeParameters: DocTypeParam[]): GenericDocPolicy => {
  const displayTypes = new Map<string, DocType>();
  for (const param of typeParameters) {
    const displayType = param.constraint ?? param.default;
    if (displayType) {
      displayTypes.set(param.name, displayType);
    }
  }
  return displayTypes;
};
export const buildTypeSubstitutions = (options: {
  decl: TSInterfaceDeclaration | TSTypeAliasDeclaration;
  args: TSType[];
  usageParsed: ParsedSource;
  usageFilePath: string;
  declarationParsed: ParsedSource;
  declarationFilePath: string;
  config: DocgenConfig;
  genericPolicy?: GenericDocPolicy;
}): Map<string, DocType> => {
  const {
    decl,
    args,
    usageParsed,
    usageFilePath,
    declarationParsed,
    declarationFilePath,
    config,
    genericPolicy,
  } = options;
  const params = decl.typeParameters?.params ?? [];
  const substitutions = new Map<string, DocType>();
  for (let index = 0; index < params.length; index++) {
    const param = params[index];
    const name = param.name.name;
    const arg = args[index];
    if (arg) {
      substitutions.set(
        name,
        buildDocType({
          tsType: arg,
          parsed: usageParsed,
          filePath: usageFilePath,
          config,
          genericPolicy,
        }),
      );
    } else if (param.default) {
      substitutions.set(
        name,
        buildDocType({
          tsType: param.default,
          parsed: declarationParsed,
          filePath: declarationFilePath,
          config,
        }),
      );
    }
  }
  return substitutions;
};
export const applyTypeSubstitutionsToProperties = (options: {
  properties: DocProperty[];
  substitutions: Map<string, DocType>;
}): DocProperty[] => {
  const { properties, substitutions } = options;
  if (substitutions.size === 0) {
    return properties;
  }
  return properties.map((prop) => ({
    ...prop,
    type: substituteDocType(prop.type, substitutions),
  }));
};
/**
 * Replaces type parameters simultaneously: a replacement was built in the usage context, so it is
 * never substituted again (`Outer<A, B> extends Inner<B, A>` keeps the swap).
 */
const substituteDocType = (type: DocType, substitutions: Map<string, DocType>): DocType => {
  const replacement = type.kind === "reference" ? substitutions.get(type.name) : undefined;
  return (
    replacement ?? mapDocTypeChildren(type, (child) => substituteDocType(child, substitutions))
  );
};

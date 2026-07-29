import type { TSInterfaceDeclaration, TSType, TSTypeAliasDeclaration } from "oxc-parser";

import type { DocgenConfig } from "../public/config";
import type { DocProperty, DocType } from "../schema/doc-schema";
import type { GenericDocPolicy } from "./generic-doc-policy";
import type { ParsedSource } from "./parser";

import { mapDocTypeChildren } from "../model/doc-type-traversal";
export type BuildDocTypeOptions = {
  tsType: TSType;
  parsed: ParsedSource;
  filePath: string;
  config: DocgenConfig;
  genericPolicy?: GenericDocPolicy;
};
export type BuildDocTypeFn = (options: BuildDocTypeOptions) => DocType;
export type BuildTypeSubstitutionsOptions = {
  decl: TSInterfaceDeclaration | TSTypeAliasDeclaration;
  args: TSType[];
  usageParsed: ParsedSource;
  usageFilePath: string;
  declarationParsed: ParsedSource;
  declarationFilePath: string;
  config: DocgenConfig;
  buildDocType: BuildDocTypeFn;
  genericPolicy?: GenericDocPolicy;
};
export type ApplyTypeSubstitutionsToPropertiesOptions = {
  properties: DocProperty[];
  substitutions: Map<string, DocType>;
};
export type SubstituteDocTypeOptions = {
  type: DocType;
  substitutions: Map<string, DocType>;
  resolving?: Set<string>;
};

export const buildTypeSubstitutions = (
  options: BuildTypeSubstitutionsOptions,
): Map<string, DocType> => {
  const {
    decl,
    args,
    usageParsed,
    usageFilePath,
    declarationParsed,
    declarationFilePath,
    config,
    buildDocType,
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
export const applyTypeSubstitutionsToProperties = (
  options: ApplyTypeSubstitutionsToPropertiesOptions,
): DocProperty[] => {
  const { properties, substitutions } = options;
  if (substitutions.size === 0) {
    return properties;
  }
  return properties.map((prop) => ({
    ...prop,
    type: substituteDocType({ type: prop.type, substitutions }),
  }));
};
export const substituteDocType = (options: SubstituteDocTypeOptions): DocType => {
  const { type, substitutions } = options;
  const resolving = options.resolving ?? new Set<string>();
  if (type.kind === "reference") {
    const replacement = substitutions.get(type.name);
    if (replacement) {
      if (resolving.has(type.name)) {
        return type;
      }

      resolving.add(type.name);
      const substituted = substituteDocType({ type: replacement, substitutions, resolving });
      resolving.delete(type.name);
      return substituted;
    }
  }

  const substitutedChildren = mapDocTypeChildren(type, (child) =>
    substituteDocType({ type: child, substitutions, resolving }),
  );
  return substitutedChildren;
};

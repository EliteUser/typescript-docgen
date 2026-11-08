import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { DocFnParam, DocProperty, DocType } from "../schema/doc-schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder";

import { normalizeBooleanLiteralUnion, removeIntrinsicUnionMembers } from "../model/doc-type-utils";
import { isExternalPath } from "../utils/path-utils";
import { buildSemanticDocType } from "./semantic-doc-type-builder";
import {
  getSemanticJSDoc,
  hasReadonlyModifier,
  isRestParameter,
  semanticSourceLocation,
} from "./semantic-source";
import {
  buildIgnoredTypeAnnotation,
  buildPropertyTypeAnnotation,
} from "./semantic-type-annotation";

/**
 * Package declarations stay out of semantic output unless external types resolve.
 */
export const shouldKeepSemanticProperty = (
  prop: DocProperty,
  config: Pick<DocgenConfig, "externalTypes">,
): boolean => config.externalTypes === "resolve" || !isExternalPath(prop.source.filePath);

export const buildSemanticProperty = (options: {
  context: SemanticResolverContext;
  symbol: TypeScript.Symbol;
  depth?: number;
}): DocProperty => {
  const { context, symbol } = options;
  const depth = options.depth ?? 0;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const type = declaration
    ? context.checker.getTypeOfSymbolAtLocation(symbol, declaration)
    : context.checker.getDeclaredTypeOfSymbol(symbol);
  const jsdoc = getSemanticJSDoc({ context, subject: symbol });
  const optional = Boolean(symbol.flags & context.ts.SymbolFlags.Optional);
  const annotationType = buildPropertyTypeAnnotation({ context, symbol });
  const docType =
    annotationType ??
    buildSemanticDocType({
      context,
      type,
      depth,
    });
  const source = declaration
    ? semanticSourceLocation(declaration)
    : { filePath: context.rootFile, line: 1, column: 0 };

  return {
    name: symbol.getName(),
    type: optional ? removeUndefinedFromDocType(docType) : docType,
    optional,
    readonly: declaration ? hasReadonlyModifier(context.ts, declaration) : false,
    description: jsdoc.description,
    tags: jsdoc.tags,
    defaultValue: jsdoc.defaultValue,
    source,
  };
};

const removeUndefinedFromDocType = (type: DocType): DocType => {
  return normalizeBooleanLiteralUnion(
    removeIntrinsicUnionMembers({
      type,
      names: ["undefined"],
      emptyFallback: { kind: "intrinsic", name: "undefined" },
    }),
  );
};

export const buildSemanticObjectProperties = (options: {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  depth: number;
}): DocProperty[] | undefined => {
  const { context, type, depth } = options;
  const properties = context.checker
    .getPropertiesOfType(type)
    .map((property) =>
      buildSemanticProperty({
        context,
        symbol: property,
        depth,
      }),
    )
    .filter((prop) => shouldKeepSemanticProperty(prop, context.config));

  return properties.length > 0 ? properties : undefined;
};

export const buildSemanticFnParam = (options: {
  context: SemanticResolverContext;
  symbol: TypeScript.Symbol;
  depth: number;
}): DocFnParam => {
  const { context, symbol, depth } = options;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const type = declaration
    ? context.checker.getTypeOfSymbolAtLocation(symbol, declaration)
    : context.checker.getAnyType();
  const annotationType = declaration
    ? buildIgnoredTypeAnnotation({ context, declaration })
    : undefined;

  return {
    name: symbol.getName(),
    type:
      annotationType ??
      buildSemanticDocType({
        context,
        type,
        depth,
      }),
    optional: Boolean(symbol.flags & context.ts.SymbolFlags.Optional),
    rest: isRestParameter(context.ts, declaration),
  };
};

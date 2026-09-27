import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { DocFnParam, DocProperty, DocType } from "../schema/doc-schema";

import {
  createArrayDocType,
  createIntersectionDocType,
  createIntrinsicDocType,
  createLiteralDocType,
  createPrimitiveDocType,
  createReferenceDocType,
  createTupleDocType,
  createUnionDocType,
} from "../model/doc-type-factory";
import { visitDocType } from "../model/doc-type-traversal";
import { resolvePresetDisplayAlias } from "../public/presets";
import { isIgnoredTypeName } from "../resolver/ignored-types";
import { getSemanticJSDoc } from "./semantic-jsdoc";
import { hasReadonlyModifier, semanticSourceLocation } from "./semantic-source";

type SemanticTypeAnnotationContext = {
  /**
   * TypeScript namespace used for syntax guards.
   */
  ts: typeof TypeScript;
  /**
   * Active checker used to resolve indexed-access annotations.
   */
  checker: TypeScript.TypeChecker;
  /**
   * Effective docgen config used for ignored and display-aliased type references.
   */
  config: Pick<DocgenConfig, "ignoreTypes" | "presets" | "tags">;
};

export type BuildIgnoredTypeAnnotationOptions = {
  /**
   * Shared semantic conversion context.
   */
  context: SemanticTypeAnnotationContext;
  /**
   * Declaration that may have an ignored explicit type annotation.
   */
  declaration: TypeScript.Declaration;
};

export const buildIgnoredTypeAnnotation = (
  options: BuildIgnoredTypeAnnotationOptions,
): DocType | undefined => {
  const { context, declaration } = options;
  const typeNode = getDeclarationTypeNode(context.ts, declaration);

  if (!typeNode) {
    return undefined;
  }

  const reference = buildTypeReferenceAnnotation(context, typeNode);

  if (!reference) {
    return undefined;
  }

  const rawName = getTypeReferenceName(context.ts, typeNode);
  if (!rawName || !isIgnoredTypeName({ config: context.config, name: rawName })) {
    return undefined;
  }

  return reference;
};

export type BuildPropertyTypeAnnotationOptions = {
  /**
   * Shared semantic conversion context.
   */
  context: SemanticTypeAnnotationContext;
  /**
   * Symbol whose declaration annotations should be inspected.
   */
  symbol: TypeScript.Symbol;
};

export const buildPropertyTypeAnnotation = (
  options: BuildPropertyTypeAnnotationOptions,
): DocType | undefined => {
  const { context, symbol } = options;
  const declarations = symbol.declarations ?? [];

  for (const declaration of declarations) {
    if (context.ts.isMethodSignature(declaration)) {
      const type = buildSignatureTypeAnnotation(context, declaration);

      if (type && containsReferenceType(type)) {
        return type;
      }
    }

    const typeNode = getDeclarationTypeNode(context.ts, declaration);

    if (!typeNode || isNeverTypeNode(context.ts, typeNode)) {
      continue;
    }

    const reference = buildPreservedTypeAnnotation(context, typeNode);

    if (reference && containsReferenceType(reference)) {
      return reference;
    }
  }

  return undefined;
};

const buildPreservedTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode,
  resolving?: Set<string>,
  allowScalar?: boolean,
): DocType | undefined => {
  const reference = buildTypeReferenceAnnotation(context, typeNode, resolving);

  if (reference) {
    return reference;
  }

  if (context.ts.isFunctionTypeNode(typeNode)) {
    return buildSignatureTypeAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isParenthesizedTypeNode(typeNode)) {
    return buildPreservedTypeAnnotation(context, typeNode.type, resolving, allowScalar);
  }

  if (context.ts.isArrayTypeNode(typeNode)) {
    const elementType = buildPreservedTypeAnnotation(
      context,
      typeNode.elementType,
      resolving,
      allowScalar,
    );

    return elementType ? createArrayDocType(elementType) : undefined;
  }

  if (context.ts.isUnionTypeNode(typeNode)) {
    return buildPreservedTypeListAnnotation(context, typeNode.types, "union", resolving);
  }

  if (context.ts.isIntersectionTypeNode(typeNode)) {
    return buildPreservedTypeListAnnotation(context, typeNode.types, "intersection", resolving);
  }

  if (context.ts.isTypeLiteralNode(typeNode)) {
    return buildTypeLiteralAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isTupleTypeNode(typeNode)) {
    return buildTupleTypeAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isTypeOperatorNode(typeNode)) {
    return buildTypeOperatorAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isConditionalTypeNode(typeNode)) {
    return buildConditionalTypeAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isIndexedAccessTypeNode(typeNode)) {
    return buildIndexedAccessTypeAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isMappedTypeNode(typeNode)) {
    return buildMappedTypeAnnotation(context, typeNode, resolving);
  }

  if (context.ts.isTemplateLiteralTypeNode(typeNode)) {
    return buildTemplateLiteralTypeAnnotation(context, typeNode, resolving);
  }

  if (allowScalar) {
    return (
      buildPrimitiveTypeAnnotation(context, typeNode) ??
      buildLiteralTypeAnnotation(context, typeNode)
    );
  }

  return undefined;
};

const buildTypeReferenceAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  if (!context.ts.isTypeReferenceNode(typeNode)) {
    return undefined;
  }

  const rawName = getTypeReferenceName(context.ts, typeNode);

  if (!rawName) {
    return undefined;
  }

  const name = resolvePresetDisplayAlias(context.config.presets, rawName);
  const typeArguments: DocType[] = [];

  for (const arg of typeNode.typeArguments ?? []) {
    const typeArgument = buildPreservedTypeAnnotation(context, arg, resolving, true);

    if (!typeArgument) {
      return undefined;
    }

    typeArguments.push(typeArgument);
  }

  if ((rawName === "Array" || rawName === "ReadonlyArray") && typeArguments.length === 1) {
    return createArrayDocType(typeArguments[0]);
  }

  if (typeArguments.length > 0) {
    return createReferenceDocType({ name, typeArguments });
  }

  return createReferenceDocType({ name });
};

const buildPreservedTypeListAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNodes: readonly TypeScript.TypeNode[],
  kind: "union" | "intersection",
  resolving?: Set<string>,
): DocType | undefined => {
  const members: DocType[] = [];

  for (const typeNode of typeNodes) {
    const member = buildPreservedTypeAnnotation(context, typeNode, resolving, true);

    if (!member) {
      return undefined;
    }

    members.push(member);
  }

  return kind === "union" ? createUnionDocType(members) : createIntersectionDocType(members);
};

type SignatureTypeNode =
  | TypeScript.FunctionTypeNode
  | TypeScript.MethodSignature
  | TypeScript.CallSignatureDeclaration;

const buildSignatureTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  signature: SignatureTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const parameters: DocFnParam[] = [];

  for (const parameter of signature.parameters) {
    const docParam = buildFunctionParameterAnnotation(context, parameter, resolving);

    if (!docParam) {
      return undefined;
    }

    parameters.push(docParam);
  }

  const returnType = signature.type
    ? buildPreservedTypeAnnotation(context, signature.type, resolving, true)
    : createIntrinsicDocType("void");

  if (!returnType) {
    return undefined;
  }

  return {
    kind: "function",
    parameters,
    returnType,
  };
};

const buildTypeLiteralAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeLiteralNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const properties = typeNode.members
    .map((member) => buildTypeElementProperty(context, member, resolving))
    .filter((property): property is NonNullable<typeof property> => Boolean(property));

  if (properties.length !== typeNode.members.length) {
    return undefined;
  }

  return { kind: "object", properties };
};

const buildTypeElementProperty = (
  context: SemanticTypeAnnotationContext,
  member: TypeScript.TypeElement,
  resolving?: Set<string>,
): DocProperty | undefined => {
  if (context.ts.isPropertySignature(member)) {
    const name = getPropertyNameText(context.ts, member.name);
    const jsDoc = getTypeElementJSDoc(context, member);
    const type = member.type
      ? buildPreservedTypeAnnotation(context, member.type, resolving, true)
      : createIntrinsicDocType("any");

    if (!name || !type) {
      return undefined;
    }

    return {
      name,
      type,
      optional: Boolean(member.questionToken),
      readonly: hasReadonlyModifier(context.ts, member),
      description: jsDoc.description,
      tags: jsDoc.tags,
      defaultValue: jsDoc.defaultValue,
      source: semanticSourceLocation(member),
    };
  }

  if (context.ts.isMethodSignature(member)) {
    const name = getPropertyNameText(context.ts, member.name);
    const jsDoc = getTypeElementJSDoc(context, member);
    const type = buildSignatureTypeAnnotation(context, member, resolving);

    if (!name || !type) {
      return undefined;
    }

    return {
      name,
      type,
      optional: Boolean(member.questionToken),
      readonly: false,
      description: jsDoc.description,
      tags: jsDoc.tags,
      defaultValue: jsDoc.defaultValue,
      source: semanticSourceLocation(member),
    };
  }

  if (context.ts.isIndexSignatureDeclaration(member)) {
    const parameter = member.parameters[0];
    const keyType = parameter?.type
      ? buildPreservedTypeAnnotation(context, parameter.type, resolving, true)
      : createPrimitiveDocType("string");
    const valueType = member.type
      ? buildPreservedTypeAnnotation(context, member.type, resolving, true)
      : createIntrinsicDocType("any");

    if (!parameter || !keyType || !valueType) {
      return undefined;
    }

    return {
      name: `[${parameter.name.getText(parameter.getSourceFile())}: ${
        keyType.kind === "primitive" ? keyType.name : "key"
      }]`,
      type: valueType,
      optional: false,
      readonly: hasReadonlyModifier(context.ts, member),
      description: "",
      tags: {},
      defaultValue: undefined,
      source: semanticSourceLocation(member),
    };
  }

  if (context.ts.isCallSignatureDeclaration(member)) {
    const type = buildSignatureTypeAnnotation(context, member, resolving);

    if (!type) {
      return undefined;
    }

    return {
      name: "__call",
      type,
      optional: false,
      readonly: false,
      ...getCallSignatureJSDoc(context, member),
      source: semanticSourceLocation(member),
    };
  }

  return undefined;
};

const getTypeElementJSDoc = (
  context: SemanticTypeAnnotationContext,
  member: TypeScript.TypeElement,
): Pick<DocProperty, "description" | "tags" | "defaultValue"> => {
  const name = "name" in member ? member.name : undefined;

  if (!name) {
    return {
      description: "",
      tags: {},
      defaultValue: undefined,
    };
  }

  const symbol = context.checker.getSymbolAtLocation(name);

  if (!symbol) {
    return {
      description: "",
      tags: {},
      defaultValue: undefined,
    };
  }

  return getSemanticJSDoc({ context, subject: symbol });
};

const getCallSignatureJSDoc = (
  context: SemanticTypeAnnotationContext,
  member: TypeScript.CallSignatureDeclaration,
): Pick<DocProperty, "description" | "tags" | "defaultValue"> => {
  const signature = context.checker.getSignatureFromDeclaration(member);

  if (!signature) {
    return {
      description: "",
      tags: {},
      defaultValue: undefined,
    };
  }

  return getSemanticJSDoc({ context, subject: signature });
};

const buildTupleTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TupleTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const elements: DocType[] = [];

  for (const element of typeNode.elements) {
    const docType = buildTupleElementAnnotation(context, element, resolving);

    if (!docType) {
      return undefined;
    }

    elements.push(docType);
  }

  return createTupleDocType(elements);
};

const buildTupleElementAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode | TypeScript.NamedTupleMember,
  resolving?: Set<string>,
): DocType | undefined => {
  if (context.ts.isNamedTupleMember(typeNode)) {
    return buildTupleElementAnnotation(context, typeNode.type, resolving);
  }

  if (context.ts.isRestTypeNode(typeNode)) {
    const type = buildPreservedTypeAnnotation(context, typeNode.type, resolving, true);

    return type ? { kind: "rest", type } : undefined;
  }

  if (context.ts.isOptionalTypeNode(typeNode)) {
    return buildPreservedTypeAnnotation(context, typeNode.type, resolving, true);
  }

  return buildPreservedTypeAnnotation(context, typeNode, resolving, true);
};

const buildTypeOperatorAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeOperatorNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const type = buildPreservedTypeAnnotation(context, typeNode.type, resolving, true);

  if (!type) {
    return undefined;
  }

  if (typeNode.operator === context.ts.SyntaxKind.KeyOfKeyword) {
    return { kind: "keyof", type };
  }

  if (typeNode.operator === context.ts.SyntaxKind.ReadonlyKeyword) {
    return type;
  }

  return undefined;
};

const buildConditionalTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.ConditionalTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const checkType = buildPreservedTypeAnnotation(context, typeNode.checkType, resolving, true);
  const extendsType = buildPreservedTypeAnnotation(context, typeNode.extendsType, resolving, true);
  const trueType = buildPreservedTypeAnnotation(context, typeNode.trueType, resolving, true);
  const falseType = buildPreservedTypeAnnotation(context, typeNode.falseType, resolving, true);

  if (!checkType || !extendsType || !trueType || !falseType) {
    return undefined;
  }

  return {
    kind: "conditional",
    checkType,
    extendsType,
    trueType,
    falseType,
  };
};

const buildIndexedAccessTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.IndexedAccessTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const resolvedProperty = buildIndexedAccessPropertyAnnotation(context, typeNode, resolving);

  if (resolvedProperty) {
    return resolvedProperty;
  }

  const objectType = buildPreservedTypeAnnotation(context, typeNode.objectType, resolving, true);
  const indexType = buildPreservedTypeAnnotation(context, typeNode.indexType, resolving, true);

  if (!objectType || !indexType) {
    return undefined;
  }

  return {
    kind: "indexedAccess",
    objectType,
    indexType,
  };
};

const buildMappedTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.MappedTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const constraintNode = typeNode.typeParameter.constraint;

  if (!constraintNode || !typeNode.type) {
    return undefined;
  }

  const constraint = buildPreservedTypeAnnotation(context, constraintNode, resolving, true);
  const type = buildPreservedTypeAnnotation(context, typeNode.type, resolving, true);

  if (!constraint || !type) {
    return undefined;
  }

  return {
    kind: "mapped",
    parameter: typeNode.typeParameter.name.text,
    constraint,
    type,
  };
};

const buildTemplateLiteralTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TemplateLiteralTypeNode,
  resolving?: Set<string>,
): DocType | undefined => {
  const spans: Array<{ text: string } | { type: DocType }> = [{ text: typeNode.head.text }];

  for (const span of typeNode.templateSpans) {
    const type = buildPreservedTypeAnnotation(context, span.type, resolving, true);

    if (!type) {
      return undefined;
    }

    spans.push({ type }, { text: span.literal.text });
  }

  return {
    kind: "templateLiteral",
    spans,
  };
};

const buildFunctionParameterAnnotation = (
  context: SemanticTypeAnnotationContext,
  parameter: TypeScript.ParameterDeclaration,
  resolving?: Set<string>,
): DocFnParam | undefined => {
  if (!parameter.type) {
    return undefined;
  }

  const type = buildPreservedTypeAnnotation(context, parameter.type, resolving, true);

  if (!type) {
    return undefined;
  }

  return {
    name: parameter.name.getText(parameter.getSourceFile()),
    type,
    optional: Boolean(parameter.questionToken),
    rest: Boolean(parameter.dotDotDotToken),
  };
};

const buildPrimitiveTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  if (typeNode.kind === context.ts.SyntaxKind.StringKeyword) {
    return createPrimitiveDocType("string");
  }

  if (typeNode.kind === context.ts.SyntaxKind.NumberKeyword) {
    return createPrimitiveDocType("number");
  }

  if (typeNode.kind === context.ts.SyntaxKind.BooleanKeyword) {
    return createPrimitiveDocType("boolean");
  }

  if (typeNode.kind === context.ts.SyntaxKind.BigIntKeyword) {
    return createPrimitiveDocType("bigint");
  }

  if (typeNode.kind === context.ts.SyntaxKind.SymbolKeyword) {
    return createPrimitiveDocType("symbol");
  }

  if (typeNode.kind === context.ts.SyntaxKind.ObjectKeyword) {
    return createPrimitiveDocType("object");
  }

  if (typeNode.kind === context.ts.SyntaxKind.AnyKeyword) {
    return createIntrinsicDocType("any");
  }

  if (typeNode.kind === context.ts.SyntaxKind.UnknownKeyword) {
    return createIntrinsicDocType("unknown");
  }

  if (typeNode.kind === context.ts.SyntaxKind.VoidKeyword) {
    return createIntrinsicDocType("void");
  }

  if (typeNode.kind === context.ts.SyntaxKind.UndefinedKeyword) {
    return createIntrinsicDocType("undefined");
  }

  if (typeNode.kind === context.ts.SyntaxKind.NullKeyword) {
    return createIntrinsicDocType("null");
  }

  return undefined;
};

const buildLiteralTypeAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  if (!context.ts.isLiteralTypeNode(typeNode)) {
    return undefined;
  }

  const literal = typeNode.literal;

  if (context.ts.isStringLiteral(literal)) {
    return createLiteralDocType(`'${literal.text}'`);
  }

  return createLiteralDocType(literal.getText(literal.getSourceFile()));
};

const containsReferenceType = (type: DocType): boolean => {
  let containsReference = false;
  visitDocType(type, (candidate) => {
    containsReference ||= candidate.kind === "reference";
  });
  return containsReference;
};

const buildIndexedAccessPropertyAnnotation = (
  context: SemanticTypeAnnotationContext,
  typeNode: TypeScript.TypeNode,
  resolving: Set<string> = new Set<string>(),
): DocType | undefined => {
  if (!context.ts.isIndexedAccessTypeNode(typeNode)) {
    return undefined;
  }

  const propertyName = getStringLiteralIndexName(context.ts, typeNode.indexType);

  if (!propertyName) {
    return undefined;
  }

  const objectType = context.checker.getTypeAtLocation(typeNode.objectType);
  const property = objectType.getProperty(propertyName);
  const declarations = property?.declarations ?? [];

  for (const declaration of declarations) {
    const declarationKey = `${declaration.getSourceFile().fileName}:${declaration.pos}`;
    if (resolving.has(declarationKey)) {
      continue;
    }

    const propertyTypeNode = getDeclarationTypeNode(context.ts, declaration);

    if (!propertyTypeNode || isNeverTypeNode(context.ts, propertyTypeNode)) {
      continue;
    }

    resolving.add(declarationKey);
    const preserved = buildPreservedTypeAnnotation(context, propertyTypeNode, resolving);
    resolving.delete(declarationKey);

    if (preserved) {
      return preserved;
    }
  }

  return undefined;
};

const getTypeReferenceName = (
  ts: typeof TypeScript,
  typeNode: TypeScript.TypeNode,
): string | undefined => {
  if (!ts.isTypeReferenceNode(typeNode)) {
    return undefined;
  }

  return typeNode.typeName.getText(typeNode.getSourceFile());
};

const getStringLiteralIndexName = (
  ts: typeof TypeScript,
  typeNode: TypeScript.TypeNode,
): string | undefined => {
  if (!ts.isLiteralTypeNode(typeNode) || !ts.isStringLiteral(typeNode.literal)) {
    return undefined;
  }

  return typeNode.literal.text;
};

const getPropertyNameText = (
  ts: typeof TypeScript,
  name: TypeScript.PropertyName,
): string | undefined => {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) {
    return name.text;
  }

  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }

  return name.getText(name.getSourceFile());
};

const getDeclarationTypeNode = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): TypeScript.TypeNode | undefined => {
  if (
    ts.isPropertySignature(declaration) ||
    ts.isPropertyDeclaration(declaration) ||
    ts.isParameter(declaration)
  ) {
    return declaration.type;
  }

  return undefined;
};

const isNeverTypeNode = (ts: typeof TypeScript, typeNode: TypeScript.TypeNode): boolean => {
  return typeNode.kind === ts.SyntaxKind.NeverKeyword;
};

import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { DocFnParam, DocProperty, DocType } from "../schema/doc-schema";
import type { SemanticReferenceLinks } from "./semantic-reference";

import {
  createArrayDocType,
  createIntersectionDocType,
  createIntrinsicDocType,
  createLiteralDocType,
  createPrimitiveDocType,
  createScalarDocType,
  createTupleDocType,
  createUnionDocType,
} from "../model/doc-type-factory";
import { someDocType } from "../model/doc-type-traversal";
import { isIgnoredTypeName } from "../resolver/ignored-types";
import { buildSemanticReference } from "./semantic-reference";
import {
  getSemanticJSDoc,
  hasReadonlyModifier,
  isProjectSemanticDeclaration,
  semanticSourceLocation,
} from "./semantic-source";

const containsReferenceType = (type: DocType): boolean =>
  someDocType(type, (candidate) => candidate.kind === "reference");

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
  config: Pick<DocgenConfig, "externalTypes" | "ignoreTypes" | "presets" | "tags">;
  /**
   * Declarations of the documented type. A type parameter of any other declaration has been
   * substituted, so its authored name would be wrong.
   */
  targetDeclarations: ReadonlySet<TypeScript.Node>;
  links?: SemanticReferenceLinks;
};

/**
 * Context for one annotation walk; `resolving` guards indexed-access property recursion.
 */
type AnnotationContext = SemanticTypeAnnotationContext & { resolving: Set<string> };

export const buildIgnoredTypeAnnotation = (options: {
  context: SemanticTypeAnnotationContext;
  declaration: TypeScript.Declaration;
}): DocType | undefined => {
  const { declaration } = options;
  const context: AnnotationContext = { ...options.context, resolving: new Set() };
  const typeNode = getDeclarationTypeNode(context.ts, declaration);

  if (!typeNode) {
    return undefined;
  }

  const reference = buildTypeReferenceAnnotation(context, typeNode);

  if (!reference) {
    return undefined;
  }

  const rawName = getTypeReferenceName(context.ts, typeNode);
  if (
    !rawName ||
    !isIgnoredTypeName({
      config: context.config,
      name: rawName,
      isProjectType: () => isProjectTypeReference(context, typeNode),
    })
  ) {
    return undefined;
  }

  return reference;
};

/**
 * Converts an authored type node, keeping its names and member order.
 */
export const buildTypeNodeAnnotation = (options: {
  context: SemanticTypeAnnotationContext;
  typeNode: TypeScript.TypeNode;
}): DocType | undefined =>
  buildPreservedTypeAnnotation(
    { ...options.context, resolving: new Set() },
    options.typeNode,
    true,
  );

/**
 * Intersection members can redeclare a property with another type, so with several declarations
 * only the one matching the resulting type speaks for the property.
 */
export const buildPropertyTypeAnnotation = (options: {
  context: SemanticTypeAnnotationContext;
  declarations: readonly TypeScript.Declaration[];
  type: TypeScript.Type;
}): DocType | undefined => {
  const { declarations, type } = options;
  const context: AnnotationContext = { ...options.context, resolving: new Set() };
  const { checker } = context;
  const required = checker.getNonNullableType(type);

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

    if (declarations.length > 1) {
      const declared = checker.getTypeFromTypeNode(typeNode);
      if (
        !checker.isTypeAssignableTo(required, declared) ||
        !checker.isTypeAssignableTo(declared, type)
      ) {
        continue;
      }
    }

    const reference = buildPreservedTypeAnnotation(context, typeNode);

    if (reference) {
      return reference;
    }
  }

  return undefined;
};

const buildPreservedTypeAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
  allowScalar?: boolean,
): DocType | undefined => {
  const reference = buildTypeReferenceAnnotation(context, typeNode);

  if (reference) {
    return reference;
  }

  if (context.ts.isFunctionTypeNode(typeNode)) {
    return buildSignatureTypeAnnotation(context, typeNode);
  }

  if (context.ts.isParenthesizedTypeNode(typeNode)) {
    return buildPreservedTypeAnnotation(context, typeNode.type, allowScalar);
  }

  if (context.ts.isArrayTypeNode(typeNode)) {
    const elementType = buildPreservedTypeAnnotation(context, typeNode.elementType, allowScalar);

    return elementType ? createArrayDocType(elementType) : undefined;
  }

  if (context.ts.isUnionTypeNode(typeNode)) {
    return buildPreservedTypeListAnnotation(context, typeNode.types, "union");
  }

  if (context.ts.isIntersectionTypeNode(typeNode)) {
    return buildPreservedTypeListAnnotation(context, typeNode.types, "intersection");
  }

  if (context.ts.isTypeLiteralNode(typeNode)) {
    return buildTypeLiteralAnnotation(context, typeNode);
  }

  if (context.ts.isTupleTypeNode(typeNode)) {
    return buildTupleTypeAnnotation(context, typeNode);
  }

  if (context.ts.isTypeQueryNode(typeNode)) {
    return {
      kind: "typeof",
      name: typeNode.exprName.getText(typeNode.getSourceFile()),
    };
  }

  if (context.ts.isTypeOperatorNode(typeNode)) {
    return buildTypeOperatorAnnotation(context, typeNode);
  }

  if (context.ts.isConditionalTypeNode(typeNode)) {
    return buildConditionalTypeAnnotation(context, typeNode);
  }

  if (context.ts.isIndexedAccessTypeNode(typeNode)) {
    return buildIndexedAccessTypeAnnotation(context, typeNode);
  }

  if (context.ts.isMappedTypeNode(typeNode)) {
    return buildMappedTypeAnnotation(context, typeNode);
  }

  if (context.ts.isTemplateLiteralTypeNode(typeNode)) {
    return buildTemplateLiteralTypeAnnotation(context, typeNode);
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
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  if (!context.ts.isTypeReferenceNode(typeNode)) {
    return undefined;
  }

  const rawName = getTypeReferenceName(context.ts, typeNode);

  if (!rawName || isSubstitutedTypeParameter(context, typeNode)) {
    return undefined;
  }

  const typeArguments: DocType[] = [];

  for (const arg of typeNode.typeArguments ?? []) {
    const typeArgument = buildPreservedTypeAnnotation(context, arg, true);

    if (!typeArgument) {
      return undefined;
    }

    typeArguments.push(typeArgument);
  }

  if ((rawName === "Array" || rawName === "ReadonlyArray") && typeArguments.length === 1) {
    return createArrayDocType(typeArguments[0]);
  }

  return buildSemanticReference({
    context,
    symbol: getReferenceSymbol(context, typeNode.typeName),
    name: rawName,
    typeArguments,
  });
};

/**
 * A member of a namespace import that failed has no symbol of its own, but the import does.
 */
const getReferenceSymbol = (
  { ts, checker }: AnnotationContext,
  typeName: TypeScript.EntityName,
): TypeScript.Symbol | undefined => {
  const located = checker.getSymbolAtLocation(typeName);
  if (located?.declarations?.length || ts.isIdentifier(typeName)) {
    return located;
  }
  let left: TypeScript.EntityName = typeName;
  while (ts.isQualifiedName(left)) {
    left = left.left;
  }
  return checker.getSymbolAtLocation(left);
};

const isSubstitutedTypeParameter = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeReferenceNode,
): boolean => {
  const { ts, checker, targetDeclarations } = context;
  const declaration = checker.getSymbolAtLocation(typeNode.typeName)?.declarations?.[0];
  if (!declaration || !ts.isTypeParameterDeclaration(declaration)) {
    return false;
  }
  const owner = declaration.parent;
  return (
    (ts.isInterfaceDeclaration(owner) ||
      ts.isTypeAliasDeclaration(owner) ||
      ts.isClassLike(owner)) &&
    !targetDeclarations.has(owner)
  );
};

const buildPreservedTypeListAnnotation = (
  context: AnnotationContext,
  typeNodes: readonly TypeScript.TypeNode[],
  kind: "union" | "intersection",
): DocType | undefined => {
  const members: DocType[] = [];

  for (const typeNode of typeNodes) {
    const member = buildPreservedTypeAnnotation(context, typeNode, true);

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
  context: AnnotationContext,
  signature: SignatureTypeNode,
): DocType | undefined => {
  const parameters: DocFnParam[] = [];

  for (const parameter of signature.parameters) {
    const docParam = buildFunctionParameterAnnotation(context, parameter);

    if (!docParam) {
      return undefined;
    }

    parameters.push(docParam);
  }

  const returnType = signature.type
    ? buildPreservedTypeAnnotation(context, signature.type, true)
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
  context: AnnotationContext,
  typeNode: TypeScript.TypeLiteralNode,
): DocType | undefined => {
  const properties = typeNode.members
    .map((member) => buildTypeElementProperty(context, member))
    .filter((property): property is NonNullable<typeof property> => Boolean(property));

  if (properties.length !== typeNode.members.length) {
    return undefined;
  }

  return { kind: "object", properties };
};

const buildTypeElementProperty = (
  context: AnnotationContext,
  member: TypeScript.TypeElement,
): DocProperty | undefined => {
  if (context.ts.isPropertySignature(member)) {
    const name = getPropertyNameText(context.ts, member.name);
    const jsDoc = getTypeElementJSDoc(context, member);
    const type = member.type
      ? buildPreservedTypeAnnotation(context, member.type, true)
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
    const type = buildSignatureTypeAnnotation(context, member);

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
      ? buildPreservedTypeAnnotation(context, parameter.type, true)
      : createPrimitiveDocType("string");
    const valueType = member.type
      ? buildPreservedTypeAnnotation(context, member.type, true)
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
    const type = buildSignatureTypeAnnotation(context, member);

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
  context: AnnotationContext,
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
  context: AnnotationContext,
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
  context: AnnotationContext,
  typeNode: TypeScript.TupleTypeNode,
): DocType | undefined => {
  const elements: DocType[] = [];

  for (const element of typeNode.elements) {
    const docType = buildTupleElementAnnotation(context, element);

    if (!docType) {
      return undefined;
    }

    elements.push(docType);
  }

  return createTupleDocType(elements);
};

const buildTupleElementAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode | TypeScript.NamedTupleMember,
): DocType | undefined => {
  if (context.ts.isNamedTupleMember(typeNode)) {
    const element = buildTupleElementAnnotation(context, typeNode.type);
    return element && typeNode.dotDotDotToken ? { kind: "rest", type: element } : element;
  }

  if (context.ts.isRestTypeNode(typeNode)) {
    const type = buildPreservedTypeAnnotation(context, typeNode.type, true);

    return type ? { kind: "rest", type } : undefined;
  }

  if (context.ts.isOptionalTypeNode(typeNode)) {
    return buildPreservedTypeAnnotation(context, typeNode.type, true);
  }

  return buildPreservedTypeAnnotation(context, typeNode, true);
};

const buildTypeOperatorAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeOperatorNode,
): DocType | undefined => {
  if (containsTypeQuery(context.ts, typeNode.type)) {
    return undefined;
  }

  const type = buildPreservedTypeAnnotation(context, typeNode.type, true);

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

/**
 * `keyof typeof X` and `(typeof X)["k"]` say nothing without their value, so the checker computes
 * them.
 */
const containsTypeQuery = (ts: typeof TypeScript, node: TypeScript.Node): boolean =>
  ts.isTypeQueryNode(node) ||
  Boolean(ts.forEachChild(node, (child) => containsTypeQuery(ts, child)));

const buildConditionalTypeAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.ConditionalTypeNode,
): DocType | undefined => {
  const checkType = buildPreservedTypeAnnotation(context, typeNode.checkType, true);
  const extendsType = buildPreservedTypeAnnotation(context, typeNode.extendsType, true);
  const trueType = buildPreservedTypeAnnotation(context, typeNode.trueType, true);
  const falseType = buildPreservedTypeAnnotation(context, typeNode.falseType, true);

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
  context: AnnotationContext,
  typeNode: TypeScript.IndexedAccessTypeNode,
): DocType | undefined => {
  const resolvedProperty = buildIndexedAccessPropertyAnnotation(context, typeNode);

  if (resolvedProperty) {
    return resolvedProperty;
  }

  if (containsTypeQuery(context.ts, typeNode.objectType)) {
    return undefined;
  }

  const objectType = buildPreservedTypeAnnotation(context, typeNode.objectType, true);
  const indexType = buildPreservedTypeAnnotation(context, typeNode.indexType, true);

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
  context: AnnotationContext,
  typeNode: TypeScript.MappedTypeNode,
): DocType | undefined => {
  const constraintNode = typeNode.typeParameter.constraint;

  if (!constraintNode || !typeNode.type) {
    return undefined;
  }

  const constraint = buildPreservedTypeAnnotation(context, constraintNode, true);
  const type = buildPreservedTypeAnnotation(context, typeNode.type, true);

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
  context: AnnotationContext,
  typeNode: TypeScript.TemplateLiteralTypeNode,
): DocType | undefined => {
  const spans: Array<{ text: string } | { type: DocType }> = [{ text: typeNode.head.text }];

  for (const span of typeNode.templateSpans) {
    const type = buildPreservedTypeAnnotation(context, span.type, true);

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
  context: AnnotationContext,
  parameter: TypeScript.ParameterDeclaration,
): DocFnParam | undefined => {
  if (!parameter.type) {
    return undefined;
  }

  const type = buildPreservedTypeAnnotation(context, parameter.type, true);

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
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  const kinds = context.ts.SyntaxKind;
  const scalars: [TypeScript.SyntaxKind, string][] = [
    [kinds.StringKeyword, "string"],
    [kinds.NumberKeyword, "number"],
    [kinds.BooleanKeyword, "boolean"],
    [kinds.BigIntKeyword, "bigint"],
    [kinds.SymbolKeyword, "symbol"],
    [kinds.ObjectKeyword, "object"],
    [kinds.AnyKeyword, "any"],
    [kinds.UnknownKeyword, "unknown"],
    [kinds.VoidKeyword, "void"],
    [kinds.UndefinedKeyword, "undefined"],
    [kinds.NullKeyword, "null"],
  ];
  const name = scalars.find(([kind]) => kind === typeNode.kind)?.[1];
  return name ? createScalarDocType(name) : undefined;
};

const buildLiteralTypeAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  if (!context.ts.isLiteralTypeNode(typeNode)) {
    return undefined;
  }

  const literal = typeNode.literal;

  if (literal.kind === context.ts.SyntaxKind.NullKeyword) {
    return createScalarDocType("null");
  }

  if (context.ts.isStringLiteral(literal)) {
    return createLiteralDocType(`'${literal.text}'`);
  }

  return createLiteralDocType(literal.getText(literal.getSourceFile()));
};

const buildIndexedAccessPropertyAnnotation = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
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
    if (context.resolving.has(declarationKey)) {
      continue;
    }

    const propertyTypeNode = getDeclarationTypeNode(context.ts, declaration);

    if (!propertyTypeNode || isNeverTypeNode(context.ts, propertyTypeNode)) {
      continue;
    }

    context.resolving.add(declarationKey);
    const preserved = buildPreservedTypeAnnotation(context, propertyTypeNode);
    context.resolving.delete(declarationKey);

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

const isProjectTypeReference = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
): boolean => {
  const { ts, checker } = context;
  if (!ts.isTypeReferenceNode(typeNode)) {
    return false;
  }
  const symbol = checker.getSymbolAtLocation(typeNode.typeName);
  const target =
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return isProjectSemanticDeclaration(target?.declarations?.[0]);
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

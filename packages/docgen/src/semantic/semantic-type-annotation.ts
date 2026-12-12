import type * as TypeScript from "typescript";

import type { DocFnParam, DocProperty, DocType } from "../schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder.types";
import type { JSDocData } from "./semantic-source.types";

import {
  createArrayDocType,
  createIntersectionDocType,
  createIntrinsicDocType,
  createPrimitiveDocType,
  createTupleDocType,
  createUnionDocType,
} from "../model";
import { buildSemanticDocType } from "./semantic-doc-type-builder";
import { buildSemanticReference } from "./semantic-reference";
import { getSemanticJSDoc, hasReadonlyModifier, semanticSourceLocation } from "./semantic-source";

/**
 * Context for one walk; `resolving` guards indexed-access property recursion. `depth` counts
 * nesting the way the checker's conversion does, so both stop at `maxDepth` alike.
 */
type AnnotationContext = SemanticResolverContext & {
  resolving: Set<TypeScript.Declaration>;
  depth: number;
};

type BuildTypeNodeAnnotationOptions = {
  context: SemanticResolverContext;
  typeNode: TypeScript.TypeNode;
};

type BuildPropertyTypeAnnotationOptions = {
  context: SemanticResolverContext;
  declarations: readonly TypeScript.Declaration[];
  type: TypeScript.Type;
  depth: number;
};

type BuildSignatureRowsOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  depth: number;
};

/**
 * Converts an authored type node, keeping its names and member order. The result is `undefined`
 * only when the node mentions a type parameter the checker has substituted.
 */
export const buildTypeNodeAnnotation = (
  options: BuildTypeNodeAnnotationOptions,
): DocType | undefined => {
  const context = {
    ...options.context,
    resolving: new Set<TypeScript.Declaration>(),
    depth: 0,
  };

  return mentionsSubstitutedParameter(context, options.typeNode)
    ? undefined
    : convertAt(context, options.typeNode);
};

/**
 * Intersection members can redeclare a property with another type, so with several declarations
 * only the one matching the resulting type speaks for the property. The result is `undefined` when
 * no declaration has anything to add to the checker's type.
 */
export const buildPropertyTypeAnnotation = (
  options: BuildPropertyTypeAnnotationOptions,
): DocType | undefined => {
  const { declarations, type, depth } = options;

  const context = {
    ...options.context,
    resolving: new Set<TypeScript.Declaration>(),
    depth,
  };
  const { ts, checker } = context;
  const required = checker.getNonNullableType(type);

  for (const declaration of declarations) {
    if (ts.isMethodSignature(declaration)) {
      const overloads = declarations.filter((overload) => ts.isMethodSignature(overload));

      if (!overloads.some((overload) => mentionsSubstitutedParameter(context, overload))) {
        const functionTypes = overloads.map((overload) => convertSignature(context, overload));

        return functionTypes.length === 1
          ? functionTypes[0]
          : createIntersectionDocType(functionTypes);
      }

      continue;
    }

    const typeNode = getDeclarationTypeNode(ts, declaration);

    if (
      !typeNode ||
      typeNode.kind === ts.SyntaxKind.NeverKeyword ||
      mentionsSubstitutedParameter(context, typeNode)
    ) {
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

    const annotation = convertAuthored(context, typeNode);

    if (annotation) {
      return annotation;
    }
  }

  return undefined;
};

/**
 * Rows for the index and call signatures of an object type, which have no property symbol, named as
 * in an authored type literal. A call signature that mentions a substituted type parameter is left
 * out: only its authored form can be shown as a row.
 */
export const buildSignatureRows = (
  options: BuildSignatureRowsOptions,
): {
  row: DocProperty;
  declaration: TypeScript.Declaration;
}[] => {
  const { type, depth } = options;

  const context = {
    ...options.context,
    resolving: new Set<TypeScript.Declaration>(),
    depth,
  };
  const { checker } = context;
  const indexRows = checker.getIndexInfosOfType(type).flatMap((info) => {
    const { declaration } = info;
    const row = declaration && convertTypeElement(context, declaration);

    if (!declaration || !row) {
      return [];
    }

    return mentionsSubstitutedParameter(context, declaration)
      ? [
          {
            row: {
              ...row,
              type: buildSemanticDocType({
                context,
                type: info.type,
                depth: depth + 1,
              }),
            },
            declaration,
          },
        ]
      : [
          {
            row,
            declaration,
          },
        ];
  });
  const callRows = type.getCallSignatures().flatMap((signature) => {
    const { declaration } = signature;
    const row =
      declaration &&
      context.ts.isCallSignatureDeclaration(declaration) &&
      !mentionsSubstitutedParameter(context, declaration)
        ? convertTypeElement(context, declaration)
        : undefined;

    return declaration && row
      ? [
          {
            row,
            declaration,
          },
        ]
      : [];
  });

  return [...indexRows, ...callRows];
};

const convertAt = (context: AnnotationContext, typeNode: TypeScript.TypeNode): DocType => {
  return (
    convertAuthored(context, typeNode) ??
    buildSemanticDocType({
      context,
      type: context.checker.getTypeFromTypeNode(typeNode),
      depth: context.depth,
    })
  );
};

/**
 * Converts a node nested in the current one.
 */
const convert = (context: AnnotationContext, typeNode: TypeScript.TypeNode): DocType => {
  return convertAt(
    {
      ...context,
      depth: context.depth + 1,
    },
    typeNode,
  );
};

const convertAll = (
  context: AnnotationContext,
  typeNodes: readonly TypeScript.TypeNode[],
): DocType[] => {
  return typeNodes.map((typeNode) => convert(context, typeNode));
};

/**
 * The shapes whose authored form says more than the checker's type. Anything else is left to the
 * checker.
 */
const convertAuthored = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeNode,
): DocType | undefined => {
  const { ts } = context;

  if (ts.isTypeReferenceNode(typeNode)) {
    return convertReference(context, typeNode);
  }

  if (ts.isFunctionTypeNode(typeNode)) {
    return convertSignature(context, typeNode);
  }

  if (ts.isParenthesizedTypeNode(typeNode)) {
    return convertAuthored(context, typeNode.type);
  }

  if (ts.isArrayTypeNode(typeNode)) {
    return createArrayDocType(convert(context, typeNode.elementType));
  }

  if (ts.isUnionTypeNode(typeNode)) {
    return createUnionDocType(convertAll(context, typeNode.types));
  }

  if (ts.isIntersectionTypeNode(typeNode)) {
    return createIntersectionDocType(convertAll(context, typeNode.types));
  }

  if (ts.isTypeLiteralNode(typeNode)) {
    return convertTypeLiteral(context, typeNode);
  }

  if (ts.isTupleTypeNode(typeNode)) {
    return createTupleDocType(
      typeNode.elements.map((element) => convertTupleElement(context, element)),
    );
  }

  if (ts.isTypeQueryNode(typeNode)) {
    return {
      kind: "typeof",
      name: typeNode.exprName.getText(typeNode.getSourceFile()),
    };
  }

  if (ts.isTypeOperatorNode(typeNode)) {
    return convertTypeOperator(context, typeNode);
  }

  if (ts.isConditionalTypeNode(typeNode)) {
    return {
      kind: "conditional",
      checkType: convert(context, typeNode.checkType),
      extendsType: convert(context, typeNode.extendsType),
      trueType: convert(context, typeNode.trueType),
      falseType: convert(context, typeNode.falseType),
    };
  }

  if (ts.isInferTypeNode(typeNode)) {
    return {
      kind: "infer",
      name: typeNode.typeParameter.name.text,
    };
  }

  if (ts.isIndexedAccessTypeNode(typeNode)) {
    return convertIndexedAccess(context, typeNode);
  }

  if (ts.isMappedTypeNode(typeNode)) {
    const constraint = typeNode.typeParameter.constraint;

    return constraint && typeNode.type
      ? {
          kind: "mapped",
          parameter: typeNode.typeParameter.name.text,
          constraint: convert(context, constraint),
          type: convert(context, typeNode.type),
        }
      : undefined;
  }

  if (ts.isTemplateLiteralTypeNode(typeNode)) {
    return {
      kind: "templateLiteral",
      spans: [
        { text: typeNode.head.text },
        ...typeNode.templateSpans.flatMap((span) => {
          return [{ type: convert(context, span.type) }, { text: span.literal.text }];
        }),
      ],
    };
  }

  return undefined;
};

const convertReference = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeReferenceNode,
): DocType => {
  const name = typeNode.typeName.getText(typeNode.getSourceFile());
  const typeArguments = convertAll(context, typeNode.typeArguments ?? []);

  if ((name === "Array" || name === "ReadonlyArray") && typeArguments.length === 1) {
    return createArrayDocType(typeArguments[0]);
  }

  return buildSemanticReference({
    context,
    symbol: getReferenceSymbol(context, typeNode.typeName),
    name,
    typeArguments,
  });
};

/**
 * A member of a namespace import that failed has no symbol of its own, but the import does.
 */
const getReferenceSymbol = (
  context: AnnotationContext,
  typeName: TypeScript.EntityName,
): TypeScript.Symbol | undefined => {
  const { ts, checker } = context;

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

/**
 * A type parameter of anything but the documented declaration has been substituted, so its authored
 * name would be wrong and only the checker's type is right.
 */
const mentionsSubstitutedParameter = (
  context: AnnotationContext,
  node: TypeScript.Node,
): boolean => {
  const { ts, checker, targetDeclarations } = context;

  if (ts.isTypeReferenceNode(node)) {
    const declaration = checker.getSymbolAtLocation(node.typeName)?.declarations?.[0];

    if (declaration && ts.isTypeParameterDeclaration(declaration)) {
      const owner = declaration.parent;

      if (
        (ts.isInterfaceDeclaration(owner) ||
          ts.isTypeAliasDeclaration(owner) ||
          ts.isClassLike(owner)) &&
        !targetDeclarations.has(owner)
      ) {
        return true;
      }
    }
  }

  return Boolean(ts.forEachChild(node, (child) => mentionsSubstitutedParameter(context, child)));
};

const convertSignature = (
  context: AnnotationContext,
  signature:
    | TypeScript.FunctionTypeNode
    | TypeScript.MethodSignature
    | TypeScript.CallSignatureDeclaration,
): DocType => {
  return {
    kind: "function",
    parameters: signature.parameters.map((parameter) => convertParameter(context, parameter)),
    returnType: signature.type ? convert(context, signature.type) : createIntrinsicDocType("void"),
  };
};

const convertParameter = (
  context: AnnotationContext,
  parameter: TypeScript.ParameterDeclaration,
): DocFnParam => {
  return {
    name: parameter.name.getText(parameter.getSourceFile()),
    type: parameter.type ? convert(context, parameter.type) : createIntrinsicDocType("any"),
    optional: Boolean(parameter.questionToken),
    rest: Boolean(parameter.dotDotDotToken),
  };
};

/**
 * A member with no row of its own, such as an accessor, leaves the whole literal to the checker,
 * and so does a literal past `maxDepth`: only expanding objects can make a schema grow without
 * end.
 */
const convertTypeLiteral = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeLiteralNode,
): DocType | undefined => {
  if (context.depth > context.config.maxDepth) {
    return undefined;
  }

  const properties = typeNode.members.map((member) => convertTypeElement(context, member));

  return properties.every((property) => property !== undefined)
    ? {
        kind: "object",
        properties,
      }
    : undefined;
};

const convertTypeElement = (
  context: AnnotationContext,
  member: TypeScript.TypeElement,
): DocProperty | undefined => {
  const { ts, checker } = context;
  const source = semanticSourceLocation(member);

  if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
    return {
      name: ts.isComputedPropertyName(member.name)
        ? member.name.getText(member.getSourceFile())
        : member.name.text,
      type: ts.isMethodSignature(member)
        ? convertSignature(context, member)
        : member.type
          ? convert(context, member.type)
          : createIntrinsicDocType("any"),
      optional: Boolean(member.questionToken),
      readonly: hasReadonlyModifier(ts, member),
      ...readJSDoc(context, checker.getSymbolAtLocation(member.name)),
      source,
    };
  }

  if (ts.isIndexSignatureDeclaration(member)) {
    const [parameter] = member.parameters;
    const keyType = parameter.type
      ? convert(context, parameter.type)
      : createPrimitiveDocType("string");

    return {
      name: `[${parameter.name.getText(parameter.getSourceFile())}: ${
        keyType.kind === "primitive" ? keyType.name : "key"
      }]`,
      type: convert(context, member.type),
      optional: false,
      readonly: hasReadonlyModifier(ts, member),
      ...readJSDoc(context, checker.getSignatureFromDeclaration(member)),
      source,
    };
  }

  if (ts.isCallSignatureDeclaration(member)) {
    return {
      name: "__call",
      type: convertSignature(context, member),
      optional: false,
      readonly: false,
      ...readJSDoc(context, checker.getSignatureFromDeclaration(member)),
      source,
    };
  }

  return undefined;
};

const readJSDoc = (
  context: AnnotationContext,
  subject: TypeScript.Symbol | TypeScript.Signature | undefined,
): JSDocData => {
  return subject
    ? getSemanticJSDoc({
        context,
        subject,
      })
    : {
        description: "",
        tags: {},
        defaultValue: undefined,
      };
};

const convertTupleElement = (
  context: AnnotationContext,
  element: TypeScript.TypeNode | TypeScript.NamedTupleMember,
): DocType => {
  const { ts } = context;

  if (ts.isNamedTupleMember(element)) {
    const type = convertTupleElement(context, element.type);

    return element.dotDotDotToken
      ? {
          kind: "rest",
          type,
        }
      : type;
  }

  if (ts.isRestTypeNode(element)) {
    return {
      kind: "rest",
      type: convert(context, element.type),
    };
  }

  return convert(context, ts.isOptionalTypeNode(element) ? element.type : element);
};

/**
 * `keyof typeof X` and `(typeof X)["k"]` say nothing without their value, so the checker computes
 * them.
 */
const containsTypeQuery = (ts: typeof TypeScript, node: TypeScript.Node): boolean => {
  return (
    ts.isTypeQueryNode(node) ||
    Boolean(ts.forEachChild(node, (child) => containsTypeQuery(ts, child)))
  );
};

const convertTypeOperator = (
  context: AnnotationContext,
  typeNode: TypeScript.TypeOperatorNode,
): DocType | undefined => {
  const { ts } = context;

  if (containsTypeQuery(ts, typeNode.type)) {
    return undefined;
  }

  if (typeNode.operator === ts.SyntaxKind.KeyOfKeyword) {
    return {
      kind: "keyof",
      type: convert(context, typeNode.type),
    };
  }

  return typeNode.operator === ts.SyntaxKind.ReadonlyKeyword
    ? convert(context, typeNode.type)
    : undefined;
};

/**
 * `C["k"]` shows what the property declares, under its authored names.
 */
const convertIndexedAccess = (
  context: AnnotationContext,
  typeNode: TypeScript.IndexedAccessTypeNode,
): DocType | undefined => {
  const { ts, checker, resolving } = context;
  const { indexType, objectType } = typeNode;

  if (ts.isLiteralTypeNode(indexType) && ts.isStringLiteral(indexType.literal)) {
    const property = checker.getTypeAtLocation(objectType).getProperty(indexType.literal.text);

    for (const declaration of property?.declarations ?? []) {
      const propertyTypeNode = getDeclarationTypeNode(ts, declaration);

      if (
        !propertyTypeNode ||
        propertyTypeNode.kind === ts.SyntaxKind.NeverKeyword ||
        resolving.has(declaration) ||
        mentionsSubstitutedParameter(context, propertyTypeNode)
      ) {
        continue;
      }

      resolving.add(declaration);
      const annotation = convertAuthored(context, propertyTypeNode);
      resolving.delete(declaration);

      if (annotation) {
        return annotation;
      }
    }

    if (property) {
      return undefined;
    }
  }

  return containsTypeQuery(ts, objectType)
    ? undefined
    : {
        kind: "indexedAccess",
        objectType: convert(context, objectType),
        indexType: convert(context, indexType),
      };
};

const getDeclarationTypeNode = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): TypeScript.TypeNode | undefined => {
  return ts.isPropertySignature(declaration) ||
    ts.isPropertyDeclaration(declaration) ||
    ts.isParameter(declaration)
    ? declaration.type
    : undefined;
};

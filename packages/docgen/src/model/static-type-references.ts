import type { ParamPattern, TSSignature, TSType, TSTypeName, TSTupleElement } from "oxc-parser";

import type { FoundDeclaration } from "../resolver/parser";
export const collectStaticTypeReferenceNames = (decl: FoundDeclaration["decl"]): Set<string> => {
  const references = new Set<string>();
  if (decl.type === "TSInterfaceDeclaration") {
    for (const parent of decl.extends ?? []) {
      if (parent.expression.type === "Identifier") {
        collectTypeName(parent.expression, references);
      }
      for (const arg of parent.typeArguments?.params ?? []) collectType(arg, references);
    }
    for (const member of decl.body.body) collectSignature(member, references);
  } else if (decl.type === "TSTypeAliasDeclaration") {
    collectType(decl.typeAnnotation, references);
  }
  return references;
};
const collectSignature = (signature: TSSignature, references: Set<string>): void => {
  if (signature.type === "TSPropertySignature") {
    if (signature.typeAnnotation) {
      collectType(signature.typeAnnotation.typeAnnotation, references);
    }
    return;
  }
  if (signature.type === "TSMethodSignature") {
    for (const param of signature.params) collectParam(param, references);
    if (signature.returnType) collectType(signature.returnType.typeAnnotation, references);
    return;
  }
  if (signature.type === "TSIndexSignature") {
    for (const parameter of signature.parameters) {
      if (parameter.typeAnnotation)
        collectType(parameter.typeAnnotation.typeAnnotation, references);
    }
    if (signature.typeAnnotation) {
      collectType(signature.typeAnnotation.typeAnnotation, references);
    }
    return;
  }
  if (signature.type === "TSCallSignatureDeclaration") {
    for (const param of signature.params) collectParam(param, references);
    if (signature.returnType) collectType(signature.returnType.typeAnnotation, references);
  }
};
const collectParam = (param: ParamPattern, references: Set<string>): void => {
  const annotation =
    param.type === "RestElement"
      ? (param.typeAnnotation ?? param.argument.typeAnnotation)
      : param.type === "TSParameterProperty"
        ? param.parameter.typeAnnotation
        : param.type === "AssignmentPattern"
          ? param.left.typeAnnotation
          : param.typeAnnotation;
  if (annotation) collectType(annotation.typeAnnotation, references);
};
const collectType = (type: TSType, references: Set<string>): void => {
  switch (type.type) {
    case "TSTypeReference":
      collectTypeName(type.typeName, references);
      for (const arg of type.typeArguments?.params ?? []) collectType(arg, references);
      break;
    case "TSUnionType":
    case "TSIntersectionType":
      for (const member of type.types) collectType(member, references);
      break;
    case "TSArrayType":
      collectType(type.elementType, references);
      break;
    case "TSTupleType":
      for (const element of type.elementTypes) collectTupleElement(element, references);
      break;
    case "TSTypeLiteral":
      for (const member of type.members) collectSignature(member, references);
      break;
    case "TSFunctionType":
      for (const param of type.params) collectParam(param, references);
      collectType(type.returnType.typeAnnotation, references);
      break;
    case "TSParenthesizedType":
      collectType(type.typeAnnotation, references);
      break;
    case "TSTypeOperator":
      collectType(type.typeAnnotation, references);
      break;
    case "TSConditionalType":
      collectType(type.checkType, references);
      collectType(type.extendsType, references);
      collectType(type.trueType, references);
      collectType(type.falseType, references);
      break;
    case "TSIndexedAccessType":
      collectType(type.objectType, references);
      collectType(type.indexType, references);
      break;
    case "TSMappedType":
      if (type.constraint) collectType(type.constraint, references);
      if (type.typeAnnotation) collectType(type.typeAnnotation, references);
      break;
    case "TSTemplateLiteralType":
      for (const templateType of type.types) collectType(templateType, references);
      break;
    case "TSJSDocNullableType":
    case "TSJSDocNonNullableType":
      collectType(type.typeAnnotation, references);
      break;
    case "TSImportType":
      for (const arg of type.typeArguments?.params ?? []) collectType(arg, references);
      break;
    case "TSConstructorType":
      for (const param of type.params) collectParam(param, references);
      collectType(type.returnType.typeAnnotation, references);
      break;
    case "TSInferType":
      if (type.typeParameter.constraint) collectType(type.typeParameter.constraint, references);
      break;
    case "TSNamedTupleMember":
      collectTupleElement(type.elementType, references);
      break;
    default:
      break;
  }
};
const collectTupleElement = (element: TSTupleElement, references: Set<string>): void => {
  if (element.type === "TSRestType") {
    collectType(element.typeAnnotation, references);
    return;
  }
  if (element.type === "TSOptionalType") {
    collectType(element.typeAnnotation, references);
    return;
  }
  if (element.type === "TSNamedTupleMember") {
    collectTupleElement(element.elementType, references);
    return;
  }
  collectType(element, references);
};
const collectTypeName = (typeName: TSTypeName, references: Set<string>): void => {
  const name = resolveStaticTypeName(typeName);
  if (name) references.add(name);
};
const resolveStaticTypeName = (typeName: TSTypeName): string | undefined => {
  if (typeName.type === "Identifier") {
    return typeName.name;
  }
  if (typeName.type === "TSQualifiedName") {
    const left = resolveStaticTypeName(typeName.left);
    return left ? `${left}.${typeName.right.name}` : undefined;
  }
  return undefined;
};

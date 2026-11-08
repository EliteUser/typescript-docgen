import type { DocType } from "../schema/doc-schema";

type DocTypeMapper = (type: DocType) => DocType;

/**
 * Reports whether `type` or any nested doc type satisfies `predicate`.
 */
export const someDocType = (type: DocType, predicate: (type: DocType) => boolean): boolean => {
  if (predicate(type)) {
    return true;
  }
  let found = false;
  visitDocTypeChildren(type, (child) => {
    found ||= someDocType(child, predicate);
  });
  return found;
};

export const mapDocType = (type: DocType, mapper: DocTypeMapper): DocType => {
  return mapper(mapDocTypeChildren(type, (child) => mapDocType(child, mapper)));
};

export const visitDocTypeChildren = (type: DocType, visit: (child: DocType) => void): void => {
  switch (type.kind) {
    case "primitive":
    case "literal":
    case "typeof":
    case "infer":
    case "intrinsic":
    case "unresolved":
      return;
    case "reference":
      type.typeArguments?.forEach(visit);
      return;
    case "union":
    case "intersection":
      type.members.forEach(visit);
      return;
    case "array":
      visit(type.elementType);
      return;
    case "tuple":
      type.elements.forEach(visit);
      return;
    case "object":
      type.properties.forEach((property) => visit(property.type));
      return;
    case "function":
      type.parameters.forEach((parameter) => visit(parameter.type));
      visit(type.returnType);
      return;
    case "mapped":
      visit(type.constraint);
      visit(type.type);
      return;
    case "conditional":
      visit(type.checkType);
      visit(type.extendsType);
      visit(type.trueType);
      visit(type.falseType);
      return;
    case "indexedAccess":
      visit(type.objectType);
      visit(type.indexType);
      return;
    case "templateLiteral":
      type.spans.forEach((span) => {
        if ("type" in span) {
          visit(span.type);
        }
      });
      return;
    case "keyof":
    case "rest":
      visit(type.type);
      return;
    default:
      return assertNever(type);
  }
};

export const mapDocTypeChildren = (type: DocType, map: (child: DocType) => DocType): DocType => {
  switch (type.kind) {
    case "primitive":
    case "literal":
    case "typeof":
    case "infer":
    case "intrinsic":
    case "unresolved":
      return type;
    case "reference":
      return type.typeArguments ? { ...type, typeArguments: type.typeArguments.map(map) } : type;
    case "union":
    case "intersection":
      return { ...type, members: type.members.map(map) };
    case "array":
      return { ...type, elementType: map(type.elementType) };
    case "tuple":
      return { ...type, elements: type.elements.map(map) };
    case "object":
      return {
        ...type,
        properties: type.properties.map((property) => ({
          ...property,
          type: map(property.type),
        })),
      };
    case "function":
      return {
        ...type,
        parameters: type.parameters.map((parameter) => ({
          ...parameter,
          type: map(parameter.type),
        })),
        returnType: map(type.returnType),
      };
    case "mapped":
      return { ...type, constraint: map(type.constraint), type: map(type.type) };
    case "conditional":
      return {
        ...type,
        checkType: map(type.checkType),
        extendsType: map(type.extendsType),
        trueType: map(type.trueType),
        falseType: map(type.falseType),
      };
    case "indexedAccess":
      return { ...type, objectType: map(type.objectType), indexType: map(type.indexType) };
    case "templateLiteral":
      return {
        ...type,
        spans: type.spans.map((span) => ("type" in span ? { type: map(span.type) } : span)),
      };
    case "keyof":
    case "rest":
      return { ...type, type: map(type.type) };
    default:
      return assertNever(type);
  }
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled DocType variant: ${JSON.stringify(value)}`);
};

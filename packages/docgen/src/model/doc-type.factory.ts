import type { DocType, DocTypeReferenceTarget } from "../schema";

import { DOC_TYPE } from "./doc-type.constants";

type CreateReferenceDocTypeOptions = {
  name: string;
  typeArguments?: DocType[];
  target?: DocTypeReferenceTarget;
};

export const createPrimitiveDocType = (name: string): DocType => {
  return {
    kind: "primitive",
    name,
  };
};

export const createIntrinsicDocType = (name: string): DocType => {
  return {
    kind: "intrinsic",
    name,
  };
};

export const createLiteralDocType = (value: string): DocType => {
  return {
    kind: "literal",
    value,
  };
};

export const createUnresolvedDocType = (text: string): DocType => {
  return {
    kind: "unresolved",
    text,
  };
};

/**
 * Maps a keyword type name to its primitive or intrinsic doc type.
 */
export const createScalarDocType = (name: string): DocType => {
  return DOC_TYPE.PRIMITIVE_SCALAR_NAMES.has(name)
    ? createPrimitiveDocType(name)
    : createIntrinsicDocType(name);
};

export const createReferenceDocType = (options: CreateReferenceDocTypeOptions): DocType => {
  const { name, typeArguments, target } = options;

  return {
    kind: "reference",
    name,
    ...(typeArguments && typeArguments.length > 0 ? { typeArguments } : {}),
    ...(target ? { target } : {}),
  };
};

/**
 * Keeps the first type for each key.
 */
export const uniqueDocTypesBy = (types: DocType[], key: (type: DocType) => string): DocType[] => {
  const seen = new Set<string>();

  return types.filter((type) => {
    const typeKey = key(type);

    if (seen.has(typeKey)) {
      return false;
    }

    seen.add(typeKey);

    return true;
  });
};

const serializeDocType = (type: DocType): string => {
  return JSON.stringify(type);
};

export const createUnionDocType = (members: DocType[]): DocType => {
  const flatMembers = members.flatMap((member) => {
    return member.kind === "union" ? member.members : member;
  });

  return {
    kind: "union",
    members: uniqueDocTypesBy(flatMembers, serializeDocType),
  };
};

export const createIntersectionDocType = (members: DocType[]): DocType => {
  const flatMembers = members.flatMap((member) => {
    return member.kind === "intersection" ? member.members : member;
  });

  return {
    kind: "intersection",
    members: uniqueDocTypesBy(flatMembers, serializeDocType),
  };
};

export const createArrayDocType = (elementType: DocType): DocType => {
  return {
    kind: "array",
    elementType,
  };
};

export const createTupleDocType = (elements: DocType[]): DocType => {
  return {
    kind: "tuple",
    elements,
  };
};

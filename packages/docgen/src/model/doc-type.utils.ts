import type { DocProperty, DocType } from "../schema";

import { createUnionDocType } from "./doc-type.factory";

type MergeUnionPropertiesOptions = {
  target: DocProperty[];
  additions: DocProperty[];
  normalize?: (property: DocProperty) => DocProperty;
};

type RemoveIntrinsicUnionMembersOptions = {
  type: DocType;
  names: readonly string[];
  emptyFallback: DocType;
};

export const flattenUnion = (type: DocType): DocType[] => {
  return type.kind === "union" ? type.members : [type];
};

export const unionOrFallback = (members: DocType[], fallback: DocType): DocType => {
  if (members.length === 0) {
    return fallback;
  }

  return members.length === 1
    ? members[0]
    : {
        kind: "union",
        members,
      };
};

export const normalizeBooleanLiteralUnion = (type: DocType): DocType => {
  const members = flattenUnion(type);

  if (members.length !== 2) {
    return type;
  }

  const literalValues = new Set(
    members.filter((member) => member.kind === "literal").map((member) => member.value),
  );

  if (literalValues.has("false") && literalValues.has("true")) {
    return {
      kind: "primitive",
      name: "boolean",
    };
  }

  return type;
};

export const removeIntrinsicUnionMembers = (
  options: RemoveIntrinsicUnionMembersOptions,
): DocType => {
  const { type, names, emptyFallback } = options;

  const blocked = new Set(names);
  const members = flattenUnion(type).filter((member) => {
    return !(member.kind === "intrinsic" && blocked.has(member.name));
  });

  if (type.kind !== "union") {
    return members.length === 0 ? emptyFallback : type;
  }

  return unionOrFallback(members, emptyFallback);
};

const mergeUnionDocProperty = (left: DocProperty, right: DocProperty): DocProperty => {
  return {
    ...left,
    type: createUnionDocType([left.type, right.type]),
    optional: left.optional || right.optional,
    readonly: left.readonly && right.readonly,
    description: left.description || right.description,
    tags: {
      ...right.tags,
      ...left.tags,
    },
    defaultValue: left.defaultValue ?? right.defaultValue,
  };
};

/**
 * Merges properties of object union members by name; repeated names become union-typed properties.
 */
export const mergeUnionProperties = (options: MergeUnionPropertiesOptions): void => {
  const { target, additions, normalize = (property) => property } = options;

  for (const property of additions) {
    const existingIndex = target.findIndex((candidate) => candidate.name === property.name);

    if (existingIndex === -1) {
      target.push(property);
    } else {
      target[existingIndex] = normalize(mergeUnionDocProperty(target[existingIndex], property));
    }
  }
};

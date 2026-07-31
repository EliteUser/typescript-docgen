import type { DocProperty } from "../schema/doc-schema";

import { createUnionDocType } from "./doc-type-factory";

export const mergeUnionDocProperty = (left: DocProperty, right: DocProperty): DocProperty => {
  return {
    ...left,
    type: createUnionDocType([left.type, right.type]),
    optional: left.optional || right.optional,
    readonly: left.readonly && right.readonly,
    description: left.description || right.description,
    tags: { ...right.tags, ...left.tags },
    defaultValue: left.defaultValue ?? right.defaultValue,
  };
};

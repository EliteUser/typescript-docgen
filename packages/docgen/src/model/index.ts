export {
  createArrayDocType,
  createIntersectionDocType,
  createIntrinsicDocType,
  createLiteralDocType,
  createPrimitiveDocType,
  createReferenceDocType,
  createScalarDocType,
  createTupleDocType,
  createUnionDocType,
  createUnresolvedDocType,
  uniqueDocTypesBy,
} from "./doc-type.factory";

export { mapDocType, visitDocTypeChildren } from "./doc-type-traversal.utils";

export {
  flattenUnion,
  mergeUnionProperties,
  normalizeBooleanLiteralUnion,
  removeIntrinsicUnionMembers,
  unionOrFallback,
} from "./doc-type.utils";

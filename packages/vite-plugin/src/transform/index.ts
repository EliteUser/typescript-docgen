export { transformGetDocs } from "./transform";

export {
  createInlineSchemaReplacement,
  isVirtualDocModuleId,
  parseVirtualDocModuleId,
  toResolvedVirtualDocModuleId,
} from "./transform-writer";

export { transformVueSfcGetDocs } from "./vue-sfc-transform";
export type { TransformOptions } from "./transform.types";

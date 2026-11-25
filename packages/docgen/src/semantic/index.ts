export { buildSemanticDocSchema } from "./semantic-doc-schema";
export { resolveSemanticExport } from "./semantic-exports";

export {
  createSemanticProjectCache,
  getSemanticProjectSelection,
  getTypeScriptVersion,
  TypeScriptSemanticService,
} from "./semantic-service";

export type { SemanticExportedType } from "./semantic-exports.types";
export type { WildcardDirectory } from "./semantic-service.types";

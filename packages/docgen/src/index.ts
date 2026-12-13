export type {
  DocSchema,
  DocEntry,
  DocProperty,
  DocType,
  DocSourceLocation,
  DocTypeParam,
  DocFnParam,
  DocTagValue,
  DocTypeReferenceTarget,
  DocHeritageReference,
  DocHeritageReferenceReason,
} from "./schema";

export type { DocgenConfig, DocTagParser, PropFilterContext } from "./config";
export { resolveConfig, DEFAULT_CONFIG } from "./config";
export { formatDocgenDiagnostic } from "./utils";

export {
  generateDocsFromSource,
  generateDocsResultFromSource,
  generateDocs,
  getDocs,
} from "./public";

export type {
  DocGenerationResult,
  GenerateDocsFromSourceOptions,
  GetDocs,
  GetDocsBatchEntry,
  GetDocsBatchResult,
  GetDocsTarget,
} from "./public";

export type { DocgenPresetName } from "./config";

/**
 * Plugin-facing API for official bundler adapters.
 *
 * `DocgenProject` is the intended integration point for adapters that need schema caching,
 * diagnostics, dependencies, and semantic service lifecycle management.
 */
export type {
  DocgenProjectBuildResult,
  DocgenProjectOptions,
  DocgenProjectRefreshResult,
  DocgenProjectImportedType,
  DocgenProjectResolveImportedTypeOptions,
  DocgenProjectSchemaOptions,
  DocgenProjectTypeKeyOptions,
} from "./project";

export type { DocgenProjectDiagnostic } from "./utils";
export { DocgenProject } from "./project";

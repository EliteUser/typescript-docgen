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
} from "./schema/doc-schema";
export type { DocgenConfig, DocTagParser, PropFilterContext } from "./public/config";
export { resolveConfig, DEFAULT_CONFIG } from "./public/config";
export { formatDocgenDiagnostic } from "./utils/diagnostics";
export {
  generateDocsFromSource,
  generateDocsResultFromSource,
  generateDocs,
  getDocs,
} from "./public/api";
export type {
  DocGenerationResult,
  GenerateDocsFromSourceOptions,
  GetDocs,
  GetDocsBatchEntry,
  GetDocsBatchResult,
  GetDocsTarget,
} from "./public/api";
export type { DocgenPresetName } from "./public/presets";

/**
 * Plugin-facing API for official bundler adapters.
 *
 * `DocgenProject` is the intended integration point for adapters that need indexing, schema
 * caching, diagnostics, dependency records, and semantic service lifecycle management.
 */
export type {
  DocgenProjectBuildMode,
  DocgenProjectBuildResult,
  DocgenProjectDependencyRecord,
  DocgenProjectDiagnostic,
  DocgenProjectFallbackReason,
  DocgenProjectOptions,
  DocgenProjectRefreshResult,
  DocgenProjectResolveImportedTypeOptions,
  DocgenProjectResolveImportPathOptions,
  DocgenProjectResolvedImportedType,
  DocgenProjectSchemaOptions,
  DocgenProjectTypeKeyOptions,
} from "./project/docgen-project";
export { DocgenProject } from "./project/docgen-project";

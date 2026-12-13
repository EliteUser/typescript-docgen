export { dedupeDiagnostics, formatDocgenDiagnostic } from "./diagnostics";
export { errorMessage } from "./errors";
export { isRecord } from "./is-record";
export { isExternalPath, isScriptFile, normalizePath } from "./path-utils";
export { filterEntryProperties } from "./prop-filter";
export { findNearestFile, findUnsupportedTsconfigShape, isFile } from "./tsconfig";
export type { DocgenProjectDiagnostic, ResolverDiagnostic } from "./diagnostics.types";

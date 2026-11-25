export type ResolverDiagnosticCode =
  | "tsconfig-not-found"
  | "tsconfig-invalid"
  | "tsconfig-unsupported"
  | "module-resolution-failed"
  | "type-resolution-failed"
  | "source-file-missing"
  | "source-read-failed"
  | "source-parse-failed";

export type ResolverDiagnostic = {
  code: ResolverDiagnosticCode;
  message: string;
  filePath?: string;
  specifier?: string;
  importer?: string;
  cause?: string;
};

export type DocgenProjectDiagnostic = ResolverDiagnostic;

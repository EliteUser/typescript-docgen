type ResolverDiagnosticCode =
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

export const dedupeDiagnostics = (
  diagnostics: readonly DocgenProjectDiagnostic[],
): DocgenProjectDiagnostic[] => {
  const seen = new Set<string>();
  return diagnostics.filter((diagnostic) => {
    const key = JSON.stringify(diagnostic);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

export const formatDocgenDiagnostic = (diagnostic: DocgenProjectDiagnostic): string => {
  const fileLabel = diagnostic.code.startsWith("tsconfig") ? "tsconfig" : "file";
  return [
    `[${diagnostic.code}] ${diagnostic.message}`,
    diagnostic.filePath ? `${fileLabel}: ${diagnostic.filePath}` : undefined,
    diagnostic.specifier ? `specifier: ${diagnostic.specifier}` : undefined,
    diagnostic.importer ? `importer: ${diagnostic.importer}` : undefined,
    diagnostic.cause ? `cause: ${diagnostic.cause}` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
};

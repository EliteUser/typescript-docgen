export const DiagnosticMessages = {
  MODULE_NOT_RESOLVED: (specifier: string, importer: string) => {
    return `Could not resolve "${specifier}" from "${importer}".`;
  },
} as const;

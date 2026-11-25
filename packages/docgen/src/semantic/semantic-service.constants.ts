export const SEMANTIC_SERVICE = {
  /**
   * "No inputs were found": a target outside the project still joins the program, so this is no
   * reason to fail.
   */
  NO_INPUTS_ERROR: 18003,
} as const;

export const DiagnosticMessages = {
  SOURCE_PARSE_FAILED: (filePath: string) => {
    return `Could not parse source file "${filePath}".`;
  },
  SOURCE_READ_FAILED: (filePath: string) => {
    return `Could not read source file "${filePath}".`;
  },
  TSCONFIG_NOT_FOUND: (tsconfigFile: string) => {
    return `Configured tsconfig file does not exist: ${tsconfigFile}.`;
  },
  TSCONFIG_INVALID_JSON: (tsconfigFile: string) => {
    return `Invalid tsconfig JSON in ${tsconfigFile}.`;
  },
  TSCONFIG_UNSUPPORTED: (tsconfigFile: string, unsupported: string) => {
    return `Unsupported tsconfig shape in ${tsconfigFile}: ${unsupported}.`;
  },
  TSCONFIG_INVALID_SETTING: (tsconfigFile: string) => {
    return `TypeScript semantic service found an invalid tsconfig setting in ${tsconfigFile}.`;
  },
} as const;

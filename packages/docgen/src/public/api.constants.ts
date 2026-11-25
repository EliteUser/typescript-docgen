export const API = {
  ANONYMOUS_FILE_NAME: "anonymous.ts",
} as const;

export const ErrorMessages = {
  GET_DOCS_NOT_COMPILED:
    "getDocs() must be compiled away by @synthfall/typescript-docgen-vite. " +
    "Ensure the plugin is configured in your vite.config.ts.",
  PARSE_ERRORS: (filePath: string, cause: string | undefined) => {
    return `Parse errors in ${filePath}:\n${cause}`;
  },
} as const;

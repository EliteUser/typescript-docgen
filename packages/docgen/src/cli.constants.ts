export const CLI = {
  USAGE: `
Usage: typescript-docgen <file> <typeName> [options]

Arguments:
  file         Path to the TypeScript file
  typeName     Name of the type to document

Options:
  --config <file>              Load JSON config file
  --ignore <types>             Comma-separated list of types to ignore
  --max-depth <n>              Maximum resolution depth (default: 3)
  --external-types <policy>    ignore, reference, or resolve
  --tsconfig <file>            Explicit tsconfig path
  --allow-empty                Print an empty schema for unresolved type names
  --fail-on-diagnostics        Fail when resolver diagnostics are produced
  --pretty                     Pretty-print output (default)
  --compact                    Compact JSON output
  --help, -h                   Show this help message

Examples:
  typescript-docgen src/Button.ts ButtonProps
  typescript-docgen src/Button.ts ButtonProps --config docgen.config.json
  typescript-docgen src/Button.ts ButtonProps --ignore HTMLAttributes,CSSProperties
  typescript-docgen src/Button.ts ButtonProps --external-types resolve
  typescript-docgen src/Button.ts ButtonProps --compact
`,
  OPTIONS: {
    config: {
      type: "string",
    },
    ignore: {
      type: "string",
    },
    "max-depth": {
      type: "string",
    },
    "external-types": {
      type: "string",
    },
    tsconfig: {
      type: "string",
    },
    "allow-empty": {
      type: "boolean",
    },
    "fail-on-diagnostics": {
      type: "boolean",
    },
    pretty: {
      type: "boolean",
    },
    compact: {
      type: "boolean",
    },
    help: {
      type: "boolean",
      short: "h",
    },
  },
  EXIT_CODE: {
    SUCCESS: 0,
    FAILURE: 1,
    INCOMPLETE: 2,
  },
  PRETTY_INDENT: 2,
  PARSE_ERROR_PREFIX: "Parse errors",
} as const;

export const ErrorMessages = {
  FAILURE: (code: string, message: string) => {
    return `Error [${code}]: ${message}`;
  },
  INVALID_POSITIONALS: "Expected exactly <file> and <typeName> arguments.",
  INVALID_MAX_DEPTH: (maxDepth: string) => {
    return `Invalid --max-depth value "${maxDepth}". Expected a non-negative integer.`;
  },
  INVALID_EXTERNAL_TYPES: (externalTypes: string) => {
    return `Invalid --external-types value "${externalTypes}". Expected ignore, reference, or resolve.`;
  },
  CONFIG_NOT_FOUND: (filePath: string) => {
    return `Config file does not exist: ${filePath}`;
  },
  INVALID_CONFIG_JSON: (filePath: string, cause: string) => {
    return `Invalid config JSON in ${filePath}: ${cause}`;
  },
  INVALID_CONFIG_ROOT: (filePath: string) => {
    return `Invalid config in ${filePath}: root value must be an object.`;
  },
  UNRESOLVED_TYPE: (typeName: string, filePath: string) => {
    return `Could not resolve type "${typeName}" in ${filePath}.`;
  },
  RESOLVER_DIAGNOSTICS_TITLE: "Resolver diagnostics:",
} as const;

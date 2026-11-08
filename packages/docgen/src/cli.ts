import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { DocgenConfig } from "./public/config";

import { generateDocsResultWithResolver } from "./public/api";
import { resolveConfig } from "./public/config";
import { matchesProjectGlobs } from "./resolver/project-file-scanner";
import { formatDocgenDiagnostic } from "./utils/diagnostics";
import { errorMessage } from "./utils/errors";
import { isRecord } from "./utils/is-record";
import { normalizePath } from "./utils/path-utils";

type CliIO = {
  cwd: string;
  stdout: Pick<typeof console, "log">;
  stderr: Pick<typeof console, "error">;
};

const USAGE = `
Usage: oxc-ts-docgen <file> <typeName> [options]

Arguments:
  file         Path to the TypeScript file
  typeName     Name of the type to document

Options:
  --config <file>              Load JSON config file
  --include <patterns>         Comma-separated file include patterns
  --exclude <patterns>         Comma-separated file exclude patterns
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
  oxc-ts-docgen src/Button.ts ButtonProps
  oxc-ts-docgen src/Button.ts ButtonProps --config docgen.config.json
  oxc-ts-docgen src/Button.ts ButtonProps --ignore HTMLAttributes,CSSProperties
  oxc-ts-docgen src/Button.ts ButtonProps --external-types resolve
  oxc-ts-docgen src/Button.ts ButtonProps --compact
`;

const OPTIONS = {
  config: { type: "string" },
  include: { type: "string" },
  exclude: { type: "string" },
  ignore: { type: "string" },
  "max-depth": { type: "string" },
  "external-types": { type: "string" },
  tsconfig: { type: "string" },
  "allow-empty": { type: "boolean" },
  "fail-on-diagnostics": { type: "boolean" },
  pretty: { type: "boolean" },
  compact: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const runCli = (args: string[], io: CliIO = defaultIO()): number => {
  const fail = (code: string, message: string, exitCode = 1): number => {
    io.stderr.error(`Error [${code}]: ${message}`);
    return exitCode;
  };

  let parsed: ReturnType<typeof parseCliArgs>;
  try {
    parsed = parseCliArgs(args, io.cwd);
  } catch (error) {
    const exitCode = fail("invalid-arguments", errorMessage(error));
    io.stdout.log(USAGE);
    return exitCode;
  }
  if (!parsed) {
    io.stdout.log(USAGE);
    return 0;
  }
  const { file, typeName, flags, overrides } = parsed;

  let config: DocgenConfig;
  try {
    config = resolveConfig({ ...loadConfigFile(flags.config, io.cwd), ...overrides });
  } catch (error) {
    return fail("invalid-configuration", errorMessage(error));
  }

  const filePath = resolve(io.cwd, file);
  const relativeFilePath = normalizePath(relative(io.cwd, filePath));
  if (!matchesProjectGlobs(relativeFilePath, config)) {
    return fail(
      "file-excluded",
      `${relativeFilePath} is excluded by the active include/exclude patterns.`,
      2,
    );
  }

  let result: ReturnType<typeof generateDocsResultWithResolver>;
  try {
    result = generateDocsResultWithResolver({ filePath, typeName, config });
  } catch (error) {
    const message = errorMessage(error);
    return fail(message.startsWith("Parse errors") ? "parse-failure" : "docgen-failure", message);
  }
  if (result.schema.entries.length === 0 && !flags["allow-empty"]) {
    return fail("unresolved-type", `Could not resolve type "${typeName}" in ${filePath}.`, 2);
  }
  if (result.diagnostics.length > 0) {
    const message = [
      "Resolver diagnostics:",
      ...result.diagnostics.map((diagnostic) => `- ${formatDocgenDiagnostic(diagnostic)}`),
    ].join("\n");
    if (flags["fail-on-diagnostics"]) {
      return fail("resolver-diagnostics", message, 2);
    }
    io.stderr.error(message);
  }
  io.stdout.log(JSON.stringify(result.schema, null, flags.compact ? undefined : 2));
  return 0;
};

/**
 * Returns `undefined` when usage was requested.
 */
const parseCliArgs = (args: string[], cwd: string) => {
  const { values: flags, positionals } = parseArgs({
    args,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (args.length === 0 || flags.help) {
    return undefined;
  }
  const [file, typeName] = positionals;
  if (!file || !typeName || positionals.length > 2) {
    throw new Error("Expected exactly <file> and <typeName> arguments.");
  }

  const overrides: Partial<DocgenConfig> = {};
  const list = (value: string) =>
    value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  if (flags.include !== undefined) overrides.include = list(flags.include);
  if (flags.exclude !== undefined) overrides.exclude = list(flags.exclude);
  if (flags.ignore !== undefined) overrides.ignoreTypes = list(flags.ignore);
  const maxDepth = flags["max-depth"];
  if (maxDepth !== undefined) {
    overrides.maxDepth = Number(maxDepth);
    if (!Number.isInteger(overrides.maxDepth) || overrides.maxDepth < 0) {
      throw new Error(`Invalid --max-depth value "${maxDepth}". Expected a non-negative integer.`);
    }
  }
  const externalTypes = flags["external-types"];
  if (externalTypes !== undefined) {
    if (
      externalTypes !== "ignore" &&
      externalTypes !== "reference" &&
      externalTypes !== "resolve"
    ) {
      throw new Error(
        `Invalid --external-types value "${externalTypes}". Expected ignore, reference, or resolve.`,
      );
    }
    overrides.externalTypes = externalTypes;
  }
  if (flags.tsconfig !== undefined) overrides.tsconfig = resolve(cwd, flags.tsconfig);
  return { file, typeName, flags, overrides };
};

/**
 * Reads a JSON config file; a relative `tsconfig` in it is resolved from the file's directory.
 */
const loadConfigFile = (configPath: string | undefined, cwd: string): Partial<DocgenConfig> => {
  if (configPath === undefined) {
    return {};
  }
  const filePath = resolve(cwd, configPath);
  if (!existsSync(filePath)) {
    throw new Error(`Config file does not exist: ${filePath}`);
  }
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(filePath, "utf-8"));
  } catch (error) {
    throw new Error(`Invalid config JSON in ${filePath}: ${errorMessage(error)}`);
  }
  if (!isRecord(config)) {
    throw new Error(`Invalid config in ${filePath}: root value must be an object.`);
  }
  const { tsconfig } = config;
  return typeof tsconfig === "string" && !isAbsolute(tsconfig)
    ? { ...config, tsconfig: resolve(dirname(filePath), tsconfig) }
    : config;
};

const defaultIO = (): CliIO => ({ cwd: process.cwd(), stdout: console, stderr: console });

const isCliEntryPoint = (): boolean =>
  process.argv[1] && existsSync(process.argv[1])
    ? realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    : false;

if (isCliEntryPoint()) {
  process.exitCode = runCli(process.argv.slice(2));
}

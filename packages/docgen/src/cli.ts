import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { CliIO } from "./cli.types";
import type { DocgenConfig } from "./config";

import { CLI, ErrorMessages } from "./cli.constants";
import { resolveConfig } from "./config";
import { generateDocsResult } from "./public";
import { formatDocgenDiagnostic, errorMessage, isRecord } from "./utils";

type FailOptions = {
  code: string;
  message: string;
  exitCode?: number;
};

export const runCli = (args: string[], io: CliIO = defaultIO()): number => {
  const fail = (options: FailOptions): number => {
    const { code, message, exitCode = CLI.EXIT_CODE.FAILURE } = options;

    io.stderr.error(ErrorMessages.FAILURE(code, message));

    return exitCode;
  };

  let parsed: ReturnType<typeof parseCliArgs>;

  try {
    parsed = parseCliArgs(args, io.cwd);
  } catch (error) {
    const exitCode = fail({
      code: "invalid-arguments",
      message: errorMessage(error),
    });

    io.stdout.log(CLI.USAGE);

    return exitCode;
  }

  if (!parsed) {
    io.stdout.log(CLI.USAGE);

    return CLI.EXIT_CODE.SUCCESS;
  }

  const { file, typeName, flags, overrides } = parsed;

  let config: DocgenConfig;

  try {
    config = resolveConfig({
      ...loadConfigFile(flags.config, io.cwd),
      ...overrides,
    });
  } catch (error) {
    return fail({
      code: "invalid-configuration",
      message: errorMessage(error),
    });
  }

  const filePath = resolve(io.cwd, file);

  let result: ReturnType<typeof generateDocsResult>;

  try {
    result = generateDocsResult({
      filePath,
      typeName,
      config,
    });
  } catch (error) {
    const message = errorMessage(error);

    return fail({
      code: message.startsWith(CLI.PARSE_ERROR_PREFIX) ? "parse-failure" : "docgen-failure",
      message,
    });
  }

  if (result.schema.entries.length === 0 && !flags["allow-empty"]) {
    return fail({
      code: "unresolved-type",
      message: ErrorMessages.UNRESOLVED_TYPE(typeName, filePath),
      exitCode: CLI.EXIT_CODE.INCOMPLETE,
    });
  }

  if (result.diagnostics.length > 0) {
    const message = [
      ErrorMessages.RESOLVER_DIAGNOSTICS_TITLE,
      ...result.diagnostics.map((diagnostic) => `- ${formatDocgenDiagnostic(diagnostic)}`),
    ].join("\n");

    if (flags["fail-on-diagnostics"]) {
      return fail({
        code: "resolver-diagnostics",
        message,
        exitCode: CLI.EXIT_CODE.INCOMPLETE,
      });
    }

    io.stderr.error(message);
  }

  io.stdout.log(JSON.stringify(result.schema, null, flags.compact ? undefined : CLI.PRETTY_INDENT));

  return CLI.EXIT_CODE.SUCCESS;
};

/**
 * Returns `undefined` when usage was requested.
 */
const parseCliArgs = (args: string[], cwd: string) => {
  const { values: flags, positionals } = parseArgs({
    args,
    options: CLI.OPTIONS,
    allowPositionals: true,
    strict: true,
  });

  if (args.length === 0 || flags.help) {
    return undefined;
  }

  const [file, typeName] = positionals;

  if (!file || !typeName || positionals.length > 2) {
    throw new Error(ErrorMessages.INVALID_POSITIONALS);
  }

  const overrides: Partial<DocgenConfig> = {};
  const list = (value: string): string[] => {
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  };

  if (flags.ignore !== undefined) {
    overrides.ignoreTypes = list(flags.ignore);
  }

  const maxDepth = flags["max-depth"];

  if (maxDepth !== undefined) {
    overrides.maxDepth = Number(maxDepth);

    if (!Number.isInteger(overrides.maxDepth) || overrides.maxDepth < 0) {
      throw new Error(ErrorMessages.INVALID_MAX_DEPTH(maxDepth));
    }
  }

  const externalTypes = flags["external-types"];

  if (externalTypes !== undefined) {
    if (
      externalTypes !== "ignore" &&
      externalTypes !== "reference" &&
      externalTypes !== "resolve"
    ) {
      throw new Error(ErrorMessages.INVALID_EXTERNAL_TYPES(externalTypes));
    }

    overrides.externalTypes = externalTypes;
  }

  if (flags.tsconfig !== undefined) {
    overrides.tsconfig = resolve(cwd, flags.tsconfig);
  }

  return {
    file,
    typeName,
    flags,
    overrides,
  };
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
    throw new Error(ErrorMessages.CONFIG_NOT_FOUND(filePath));
  }

  let config: unknown;

  try {
    config = JSON.parse(readFileSync(filePath, "utf-8"));
  } catch (error) {
    throw new Error(ErrorMessages.INVALID_CONFIG_JSON(filePath, errorMessage(error)));
  }

  if (!isRecord(config)) {
    throw new Error(ErrorMessages.INVALID_CONFIG_ROOT(filePath));
  }

  const { tsconfig } = config;

  if (typeof tsconfig === "string" && !isAbsolute(tsconfig)) {
    return {
      ...config,
      tsconfig: resolve(dirname(filePath), tsconfig),
    };
  }

  return config;
};

const defaultIO = (): CliIO => {
  return {
    cwd: process.cwd(),
    stdout: console,
    stderr: console,
  };
};

const isCliEntryPoint = (): boolean => {
  if (!process.argv[1] || !existsSync(process.argv[1])) {
    return false;
  }

  return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
};

if (isCliEntryPoint()) {
  process.exitCode = runCli(process.argv.slice(2));
}

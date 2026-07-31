import type { NapiResolveOptions } from "oxc-resolver";

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ResolverFactory } from "oxc-resolver";

import type { DocgenConfig } from "../public/config";

import { errorMessage } from "../utils/errors";
import { normalizePath } from "../utils/path-utils";
import { findNearestTsconfig } from "../utils/tsconfig";

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
export type ResolverDiagnosticCode =
  | "tsconfig-not-found"
  | "tsconfig-invalid"
  | "tsconfig-unsupported"
  | "resolver-setup-failed"
  | "module-resolution-failed"
  | "source-file-missing"
  | "source-read-failed"
  | "source-parse-failed"
  | "static-extraction-incomplete";
export type ResolverDiagnostic = {
  code: ResolverDiagnosticCode;
  message: string;
  filePath?: string;
  specifier?: string;
  importer?: string;
  cause?: string;
};
export class ModuleResolver {
  private readonly resolver: ResolverFactory;
  private readonly resolverWithoutTsconfig: ResolverFactory;
  private readonly resolutionCache = new Map<string, string | undefined>();
  private readonly explicitTsconfig: string | undefined;
  private readonly validatedTsconfigs = new Set<string>();
  private readonly diagnostics = new Map<string, ResolverDiagnostic>();
  constructor(config: DocgenConfig) {
    this.explicitTsconfig = config.tsconfig ? normalizePath(resolve(config.tsconfig)) : undefined;
    if (this.explicitTsconfig) this.validateTsconfigFile(this.explicitTsconfig);
    this.resolver = this.createResolver(config);
    this.resolverWithoutTsconfig = new ResolverFactory(createResolverOptions(config, false));
  }
  resolveImport(specifier: string, fromFile: string): string | undefined {
    const key = resolutionCacheKey(specifier, fromFile);
    if (this.resolutionCache.has(key)) {
      return this.resolutionCache.get(key);
    }
    const resolved = this.resolveImportUncached(specifier, fromFile);
    this.resolutionCache.set(key, resolved);
    return resolved;
  }
  clearCache(): void {
    this.resolver.clearCache();
    this.resolverWithoutTsconfig.clearCache();
    this.resolutionCache.clear();
  }
  clearDiagnostics(): void {
    this.diagnostics.clear();
  }
  clearDiagnosticsForImporter(filePath: string): void {
    const importer = normalizePath(filePath);
    for (const [key, diagnostic] of this.diagnostics) {
      if (diagnostic.importer === importer) {
        this.diagnostics.delete(key);
      }
    }
  }
  getDiagnostics(): ResolverDiagnostic[] {
    return [...this.diagnostics.values()];
  }
  private resolveImportUncached(specifier: string, fromFile: string): string | undefined {
    if (!this.explicitTsconfig) this.validateNearestTsconfig(fromFile);
    let resolutionError: unknown;
    try {
      const result = this.resolver.resolveFileSync(fromFile, specifier);
      if (result.path) {
        this.clearModuleResolutionDiagnostic(specifier, fromFile);
        return normalizePath(result.path);
      }
    } catch (error) {
      resolutionError = error;
    }
    const hasTsconfigDiagnostic = [...this.diagnostics.values()].some((diagnostic) =>
      diagnostic.code.startsWith("tsconfig-"),
    );
    if (resolutionError || hasTsconfigDiagnostic || specifier.startsWith(".")) {
      try {
        const result = this.resolverWithoutTsconfig.resolveFileSync(fromFile, specifier);
        if (result.path) {
          this.clearModuleResolutionDiagnostic(specifier, fromFile);
          return normalizePath(result.path);
        }
      } catch {
        // Report the configured resolver failure below.
      }
    }
    this.addDiagnostic({
      code: "module-resolution-failed",
      message: `Could not resolve "${specifier}" from "${normalizePath(fromFile)}".`,
      specifier,
      importer: normalizePath(fromFile),
      cause: resolutionError ? errorMessage(resolutionError) : undefined,
    });
    return undefined;
  }
  private createResolver(config: DocgenConfig): ResolverFactory {
    try {
      return new ResolverFactory(createResolverOptions(config));
    } catch (error) {
      this.addDiagnostic({
        code: "resolver-setup-failed",
        message: "Could not initialize the TypeScript module resolver.",
        cause: errorMessage(error),
      });
      return new ResolverFactory(createResolverOptions(config, false));
    }
  }
  private validateNearestTsconfig(fromFile: string): void {
    const tsconfig = findNearestTsconfig(dirname(fromFile));
    if (tsconfig) this.validateTsconfigFile(tsconfig);
  }
  private validateTsconfigFile(filePath: string): void {
    const normalized = normalizePath(resolve(filePath));
    if (this.validatedTsconfigs.has(normalized)) {
      return;
    }
    this.validatedTsconfigs.add(normalized);
    if (!existsSync(normalized)) {
      this.addDiagnostic({
        code: "tsconfig-not-found",
        filePath: normalized,
        message: `Configured tsconfig file does not exist: ${normalized}.`,
      });
      return;
    }
    try {
      if (!statSync(normalized).isFile()) {
        this.addDiagnostic({
          code: "tsconfig-not-found",
          filePath: normalized,
          message: `Configured tsconfig path is not a file: ${normalized}.`,
        });
        return;
      }
    } catch (error) {
      this.addDiagnostic({
        code: "tsconfig-not-found",
        filePath: normalized,
        message: `Could not read configured tsconfig file: ${normalized}.`,
        cause: errorMessage(error),
      });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(readFileSync(normalized, "utf-8")));
    } catch (error) {
      this.addDiagnostic({
        code: "tsconfig-invalid",
        filePath: normalized,
        message: `Invalid tsconfig JSON in ${normalized}.`,
        cause: errorMessage(error),
      });
      return;
    }
    const unsupported = validateTsconfigShape(parsed);
    if (unsupported) {
      this.addDiagnostic({
        code: "tsconfig-unsupported",
        filePath: normalized,
        message: `Unsupported tsconfig shape in ${normalized}: ${unsupported}.`,
      });
    }
  }
  private addDiagnostic(diagnostic: ResolverDiagnostic): void {
    this.diagnostics.set(diagnosticKey(diagnostic), diagnostic);
  }
  private clearModuleResolutionDiagnostic(specifier: string, fromFile: string): void {
    this.diagnostics.delete(moduleResolutionDiagnosticKey(specifier, fromFile));
  }
}
const createResolverOptions = (config: DocgenConfig, useTsconfig = true): NapiResolveOptions => {
  const options: NapiResolveOptions = {
    conditionNames: ["node", "import"],
    extensions: RESOLVE_EXTENSIONS,
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    },
    mainFiles: ["index"],
  };
  if (useTsconfig) {
    options.tsconfig =
      config.tsconfig !== undefined
        ? { configFile: resolve(config.tsconfig), references: "auto" }
        : "auto";
  }
  return options;
};
const diagnosticKey = (diagnostic: ResolverDiagnostic): string => {
  if (
    diagnostic.code === "module-resolution-failed" &&
    diagnostic.specifier &&
    diagnostic.importer
  ) {
    return moduleResolutionDiagnosticKey(diagnostic.specifier, diagnostic.importer);
  }
  return [
    diagnostic.code,
    diagnostic.filePath,
    diagnostic.specifier,
    diagnostic.importer,
    diagnostic.message,
  ].join("\0");
};
const moduleResolutionDiagnosticKey = (specifier: string, fromFile: string): string => {
  return ["module-resolution-failed", normalizePath(fromFile), specifier].join("\0");
};
const resolutionCacheKey = (specifier: string, fromFile: string): string => {
  return `${normalizePath(fromFile)}\0${specifier}`;
};
const validateTsconfigShape = (value: unknown): string | undefined => {
  if (!isRecord(value)) {
    return "root must be a JSON object";
  }
  const compilerOptions = value.compilerOptions;
  if (compilerOptions !== undefined && !isRecord(compilerOptions)) {
    return "compilerOptions must be an object";
  }
  if (!isRecord(compilerOptions)) {
    return undefined;
  }
  if (compilerOptions.baseUrl !== undefined && typeof compilerOptions.baseUrl !== "string") {
    return "compilerOptions.baseUrl must be a string";
  }
  const paths = compilerOptions.paths;
  if (paths === undefined) {
    return undefined;
  }
  if (!isRecord(paths)) {
    return "compilerOptions.paths must be an object";
  }
  for (const [alias, targets] of Object.entries(paths)) {
    if (typeof targets === "string") {
      continue;
    }
    if (Array.isArray(targets) && targets.every((target) => typeof target === "string")) {
      continue;
    }
    return `compilerOptions.paths["${alias}"] must be a string or string array`;
  }
  return undefined;
};
const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};
const stripJsonCommentsAndTrailingCommas = (source: string): string => {
  return stripTrailingCommas(stripJsonComments(source));
};
const stripJsonComments = (source: string): string => {
  let result = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (inString) {
      result += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      result += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
      continue;
    }
    result += char;
  }
  return result;
};
const stripTrailingCommas = (source: string): string => {
  let result = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inString) {
      result += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === ",") {
      let lookahead = i + 1;
      while (/\s/.test(source[lookahead] ?? "")) lookahead++;
      if (source[lookahead] === "}" || source[lookahead] === "]") {
        continue;
      }
    }
    result += char;
  }
  return result;
};

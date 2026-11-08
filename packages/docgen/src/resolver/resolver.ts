import type { TSInterfaceDeclaration, TSTypeAliasDeclaration, TSEnumDeclaration } from "oxc-parser";

import { readFileSync, statSync } from "node:fs";

import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "./module-resolver";
import type { FoundDeclaration, ParsedSource } from "./parser";

import {
  createSemanticProjectCache,
  getSemanticProjectSelection,
  TypeScriptSemanticService,
} from "../semantic/semantic-service";
import { errorMessage } from "../utils/errors";
import { isExternalPath, normalizePath } from "../utils/path-utils";
import { ModuleResolver } from "./module-resolver";
import { parseSource, findTypeDeclaration } from "./parser";
export type ResolvedType = {
  decl: TSInterfaceDeclaration | TSTypeAliasDeclaration | TSEnumDeclaration;
  /**
   * Every same-name declaration in source order; repeated interfaces merge.
   */
  declarations: FoundDeclaration["declarations"];
  parsed: ParsedSource;
  filePath: string;
  sourceFiles: string[];
};
const toResolvedType = (
  found: FoundDeclaration,
  parsed: ParsedSource,
  filePath: string,
): ResolvedType => ({
  decl: found.decl,
  declarations: found.declarations,
  parsed,
  filePath,
  sourceFiles: [filePath],
});
type ResolveImportedTypeResult = {
  resolved: ResolvedType | undefined;
  sourceFiles: string[];
};
type ResolutionScope = {
  diagnostics: Map<string, ResolverDiagnostic>;
  files: Set<string>;
};
type ScopedResolution<T> = {
  value: T;
  /**
   * Diagnostics produced or re-observed by resolver work inside the scope.
   */
  diagnostics: ResolverDiagnostic[];
  /**
   * Source files the scoped work attempted to read, including missing or unparsable files.
   */
  files: string[];
};
type CacheEntry = {
  parsed: ParsedSource;
  mtime: number;
};
type ResolveTypeOptions = {
  typeName: string;
  fromFile: string;
  fromParsed: ParsedSource;
};
type ResolveImportedTypeOptions = {
  specifier: string;
  importedName: string;
  fromFile: string;
};
/**
 * State shared by one export lookup through re-export chains.
 */
type ExportLookup = {
  visited: Set<string>;
  allowExternal: boolean;
  /**
   * Every module the lookup reached, including dead ends.
   */
  sourceFiles: Set<string>;
};
export class TypeResolver {
  private fileCache = new Map<string, CacheEntry>();
  private resolvingStack = new Set<string>();
  private semanticServices = new Map<string, TypeScriptSemanticService>();
  private semanticProjects = createSemanticProjectCache();
  private sourceDiagnostics = new Map<string, ResolverDiagnostic>();
  private moduleResolver: ModuleResolver;
  private scope: ResolutionScope | undefined;
  readonly config: DocgenConfig;
  constructor(config: DocgenConfig) {
    this.config = config;
    this.moduleResolver = new ModuleResolver(config);
  }
  resolveType(options: ResolveTypeOptions): ResolvedType | undefined {
    return this.resolveTypeInternal({
      ...options,
      allowExternal: this.config.externalTypes === "resolve",
    });
  }
  /**
   * Resolves a name only to declarations inside the project, without reading installed packages.
   */
  resolveProjectType(options: ResolveTypeOptions): ResolvedType | undefined {
    const resolved = this.resolveTypeInternal({ ...options, allowExternal: false });
    return resolved && !isExternalPath(resolved.filePath) ? resolved : undefined;
  }
  resolveTypeReference(options: ResolveTypeOptions): ResolvedType | undefined {
    return this.resolveTypeInternal({ ...options, allowExternal: true });
  }
  private resolveTypeInternal(
    options: ResolveTypeOptions & {
      /**
       * Whether package declarations may be resolved as references without expansion.
       */
      allowExternal: boolean;
    },
  ): ResolvedType | undefined {
    const { typeName, fromFile, fromParsed } = options;
    const stackKey = `${normalizePath(fromFile)}:${typeName}`;
    if (this.resolvingStack.has(stackKey)) {
      return undefined;
    }
    this.resolvingStack.add(stackKey);
    try {
      const localDecl = findTypeDeclaration(fromParsed, typeName);
      if (localDecl) {
        return toResolvedType(localDecl, fromParsed, fromFile);
      }
      const importInfo = fromParsed.index.importsByLocalName.get(typeName);
      if (!importInfo) {
        return undefined;
      }
      return this.resolveImportedTypeWithDependencies(
        {
          specifier: importInfo.source,
          importedName: importInfo.importedName ?? typeName,
          fromFile,
        },
        options.allowExternal,
      ).resolved;
    } finally {
      this.resolvingStack.delete(stackKey);
    }
  }
  resolveImportedType(options: ResolveImportedTypeOptions): ResolvedType | undefined {
    return this.resolveImportedTypeWithDependencies(
      options,
      this.config.externalTypes === "resolve",
    ).resolved;
  }
  resolveImportedTypeDependencies(options: ResolveImportedTypeOptions): string[] {
    return this.resolveImportedTypeWithDependencies(
      options,
      this.config.externalTypes === "resolve",
    ).sourceFiles;
  }
  resolveMissingImportCandidates(specifier: string, fromFile: string): string[] {
    return this.moduleResolver.getUnresolvedImportCandidates(specifier, fromFile);
  }
  private resolveImportedTypeWithDependencies(
    options: ResolveImportedTypeOptions,
    allowExternal: boolean,
  ): ResolveImportedTypeResult {
    const lookup: ExportLookup = { visited: new Set(), allowExternal, sourceFiles: new Set() };
    const resolved = this.resolveExportFromSource(
      options.specifier,
      options.importedName,
      options.fromFile,
      lookup,
    );
    return { resolved, sourceFiles: resolved?.sourceFiles ?? [...lookup.sourceFiles] };
  }
  /**
   * Runs resolver work while collecting the files and diagnostics it touches, so one schema build
   * reports and depends on exactly what it used.
   */
  collect<T>(run: () => T): ScopedResolution<T> {
    const outer = this.scope;
    const scope: ResolutionScope = { diagnostics: new Map(), files: new Set() };
    this.scope = scope;
    try {
      const value = run();
      return { value, diagnostics: [...scope.diagnostics.values()], files: [...scope.files] };
    } finally {
      this.scope = outer;
      if (outer) {
        for (const file of scope.files) outer.files.add(file);
        for (const [key, diagnostic] of scope.diagnostics) outer.diagnostics.set(key, diagnostic);
      }
    }
  }
  traceFiles(files: Iterable<string>): void {
    for (const file of files) {
      this.scope?.files.add(normalizePath(file));
    }
  }
  parseFileCached(filePath: string): ParsedSource | undefined {
    const key = normalizePath(filePath);
    this.sourceDiagnostics.delete(key);
    this.scope?.files.add(key);
    const parsed = this.readParsedSource(filePath, key);
    const diagnostic = this.sourceDiagnostics.get(key);
    if (diagnostic) {
      this.scope?.diagnostics.set(`source:${key}`, diagnostic);
    }
    return parsed;
  }
  private readParsedSource(filePath: string, key: string): ParsedSource | undefined {
    let mtime: number;
    try {
      const stats = statSync(filePath);
      mtime = stats.mtimeMs;
    } catch (error) {
      this.sourceDiagnostics.set(key, {
        code: isMissingFileError(error) ? "source-file-missing" : "source-read-failed",
        message: `Could not read source file "${key}".`,
        filePath: key,
        cause: errorMessage(error),
      });
      return undefined;
    }

    const cached = this.fileCache.get(key);
    if (cached && cached.mtime === mtime) {
      return cached.parsed;
    }

    let source: string;
    try {
      source = readFileSync(filePath, "utf-8");
    } catch (error) {
      this.sourceDiagnostics.set(key, {
        code: "source-read-failed",
        message: `Could not read source file "${key}".`,
        filePath: key,
        cause: errorMessage(error),
      });
      return undefined;
    }

    try {
      const parsed = parseSource(source, filePath);
      this.fileCache.set(key, { parsed, mtime });
      return parsed;
    } catch (error) {
      this.sourceDiagnostics.set(key, {
        code: "source-parse-failed",
        message: `Could not parse source file "${key}".`,
        filePath: key,
        cause: errorMessage(error),
      });
      return undefined;
    }
  }
  clearCache(): void {
    this.fileCache.clear();
    this.moduleResolver.clearCache();
    this.moduleResolver.clearDiagnostics();
    this.sourceDiagnostics.clear();
  }
  getDiagnostics(): ResolverDiagnostic[] {
    return [
      ...this.moduleResolver.getDiagnostics(),
      ...this.sourceDiagnostics.values(),
      ...[...this.semanticServices.values()].flatMap((service) => service.getDiagnostics()),
    ];
  }
  /**
   * Returns whether the change can reach schemas no dependency leads to.
   */
  invalidateFile(filePath: string): boolean {
    this.fileCache.delete(normalizePath(filePath));
    this.moduleResolver.clearDiagnosticsForImporter(filePath);
    this.moduleResolver.clearCache();
    return [...this.semanticServices.values()]
      .map((service) => service.invalidateFile(filePath))
      .some(Boolean);
  }
  reloadProjectConfig(): void {
    this.clearCache();
    for (const service of this.semanticServices.values()) {
      service.dispose();
    }
    this.semanticServices.clear();
    this.semanticProjects = createSemanticProjectCache();
    this.moduleResolver = new ModuleResolver(this.config);
  }
  resolveImportPath(specifier: string, fromFile: string): string | undefined {
    const resolved = this.moduleResolver.resolveImport(specifier, fromFile);
    if (!resolved && this.scope) {
      const diagnostic = this.moduleResolver.getResolutionDiagnostic(specifier, fromFile);
      if (diagnostic) {
        this.scope.diagnostics.set(`module:${normalizePath(fromFile)}:${specifier}`, diagnostic);
      }
      // Creating any candidate file must rebuild the schema that failed to resolve it.
      for (const candidate of this.moduleResolver.getUnresolvedImportCandidates(
        specifier,
        fromFile,
      )) {
        this.scope.files.add(normalizePath(candidate));
      }
    }
    return resolved;
  }
  /**
   * Diagnostics describing resolver and TypeScript project setup, which apply to every build.
   */
  getSetupDiagnostics(): ResolverDiagnostic[] {
    return this.getDiagnostics().filter(
      (diagnostic) =>
        diagnostic.code.startsWith("tsconfig-") || diagnostic.code === "resolver-setup-failed",
    );
  }
  dispose(): void {
    for (const service of this.semanticServices.values()) {
      service.dispose();
    }
    this.semanticServices.clear();
  }

  getSemanticService(filePath?: string): TypeScriptSemanticService {
    const service = this.getProjectSemanticService(filePath);
    if (filePath) {
      service.ensureFile(filePath);
    }
    return service;
  }
  /**
   * The service of the project owning `filePath`, without making the file part of its program. A
   * consumer asking for an import may not be TypeScript at all.
   */
  getProjectSemanticService(filePath?: string): TypeScriptSemanticService {
    const selection = this.selectSemanticProject(filePath);
    const existing = this.semanticServices.get(selection.key);
    if (existing) {
      return existing;
    }
    const service = new TypeScriptSemanticService({
      config: this.config,
      currentDirectory: selection.currentDirectory,
      project: selection.project,
    });
    this.semanticServices.set(selection.key, service);
    return service;
  }
  isProjectConfigFile(filePath: string): boolean {
    return [...this.semanticProjects.projects.values()].some((project) =>
      project.configFiles.includes(filePath),
    );
  }
  getProjectConfigDependencies(filePath?: string): string[] {
    return this.selectSemanticProject(filePath).configFiles;
  }
  private selectSemanticProject(filePath?: string) {
    return getSemanticProjectSelection({
      config: this.config,
      cache: this.semanticProjects,
      filePath,
    });
  }
  updateSemanticFile(filePath: string, source: string): void {
    this.getSemanticService(filePath).updateFile(filePath, source);
  }
  private resolveExportedType(
    exportName: string,
    fromFile: string,
    fromParsed: ParsedSource,
    lookup: ExportLookup,
  ): ResolvedType | undefined {
    if (exportName === "default" && fromParsed.index.defaultExportName) {
      const defaultDecl = findTypeDeclaration(fromParsed, fromParsed.index.defaultExportName);
      if (defaultDecl) {
        return toResolvedType(defaultDecl, fromParsed, fromFile);
      }
    }
    const localName = fromParsed.index.localExportsByName.get(exportName);
    if (localName) {
      const local = findTypeDeclaration(fromParsed, localName);
      if (local) {
        return toResolvedType(local, fromParsed, fromFile);
      }
    }
    const explicit = fromParsed.index.reExportsByName.get(exportName) ?? [];
    for (const reExport of explicit) {
      const resolved = this.resolveExportFromSource(
        reExport.source,
        reExport.importedName,
        fromFile,
        lookup,
      );
      if (resolved) {
        return resolved;
      }
    }
    for (const source of exportName === "default" ? [] : fromParsed.index.exportAllSources) {
      const resolved = this.resolveExportFromSource(source, exportName, fromFile, lookup);
      if (resolved) {
        return resolved;
      }
    }
    return undefined;
  }
  private resolveExportFromSource(
    source: string,
    exportName: string,
    fromFile: string,
    lookup: ExportLookup,
  ): ResolvedType | undefined {
    const resolvedPath = this.resolveImportPath(source, fromFile);
    if (!resolvedPath || (isExternalPath(resolvedPath) && !lookup.allowExternal)) {
      return undefined;
    }
    const key = `${normalizePath(resolvedPath)}:${exportName}`;
    if (lookup.visited.has(key)) {
      return undefined;
    }
    lookup.visited.add(key);
    lookup.sourceFiles.add(resolvedPath);
    const parsed = this.parseFileCached(resolvedPath);
    if (!parsed) {
      return undefined;
    }
    const found = findTypeDeclaration(parsed, exportName);
    if (found?.exported) {
      return toResolvedType(found, parsed, resolvedPath);
    }
    const resolved = this.resolveExportedType(exportName, resolvedPath, parsed, lookup);
    return resolved
      ? { ...resolved, sourceFiles: [resolvedPath, ...resolved.sourceFiles] }
      : undefined;
  }
}

const isMissingFileError = (error: unknown): boolean => {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }

  return error.code === "ENOENT";
};

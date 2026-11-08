import { resolve as resolvePath } from "node:path";

import type { DocgenConfig } from "../public/config";
import type { ResolutionFallbackReason } from "../resolver/resolution-controller";
import type { DocSchema } from "../schema/doc-schema";
import type { SemanticExportedType } from "../semantic/semantic-exports";
import type { DocgenProjectDiagnostic } from "../utils/diagnostics";
import type { DocgenProjectBuildResult } from "./project-schema-cache";
import type { ProjectIndexBuildMode, ProjectTypeIndexEntry } from "./project-type-index";

import { createConfigHash } from "../public/config";
import { isProjectSourceFile } from "../resolver/project-file-scanner";
import { TypeResolver } from "../resolver/resolver";
import { resolveSemanticExport } from "../semantic/semantic-exports";
import { dedupeDiagnostics } from "../utils/diagnostics";
import { normalizePath } from "../utils/path-utils";
import { ProjectDependencyIndex } from "./project-dependency-index";
import { ProjectSchemaCache } from "./project-schema-cache";
import { ProjectTypeIndex } from "./project-type-index";

export type DocgenProjectBuildMode = ProjectIndexBuildMode;

export type { DocgenProjectDiagnostic } from "../utils/diagnostics";

export type DocgenProjectFallbackReason = ResolutionFallbackReason;

export type { DocgenProjectBuildResult } from "./project-schema-cache";

export type DocgenProjectOptions = {
  /**
   * Resolved docgen configuration used by all project services.
   */
  config: DocgenConfig;
  /**
   * Startup indexing and eager schema build policy.
   */
  buildMode?: DocgenProjectBuildMode;
  /**
   * Stable configuration hash included in type cache keys.
   */
  configHash?: string;
};

export type DocgenProjectRefreshResult = {
  /**
   * Whether a source file or tracked TypeScript configuration triggered the refresh.
   */
  kind: "source" | "config";
  /**
   * Schema keys whose result a consumer would see change: rebuilt to a different schema or
   * diagnostics, created, or removed. A configuration refresh reports every key.
   */
  affectedKeys: string[];
  /**
   * Previously indexed keys that no longer exist.
   */
  removedKeys: string[];
  /**
   * Schemas rebuilt during the refresh.
   */
  buildResults: DocgenProjectBuildResult[];
};

export type DocgenProjectTypeKeyOptions = {
  /**
   * Source file that owns the type declaration.
   */
  filePath: string;
  /**
   * Type declaration name.
   */
  typeName: string;
};

export type DocgenProjectSchemaOptions = {
  /**
   * Source file where the requested type is declared.
   */
  sourceFile: string;
  /**
   * Requested type name.
   */
  typeName: string;
};

export type DocgenProjectResolveImportedTypeOptions = {
  /**
   * Import specifier from the consuming module.
   */
  specifier: string;
  /**
   * Imported type name to resolve.
   */
  importedName: string;
  /**
   * File that owns the import declaration.
   */
  fromFile: string;
};

export type DocgenProjectImportedType = SemanticExportedType;

/**
 * Adapter-facing project facade for indexing, schema caching, resolver reuse, diagnostics,
 * dependencies, and semantic service lifecycle.
 */
export class DocgenProject {
  private readonly config: DocgenConfig;
  private readonly configHash: string;
  private readonly resolver: TypeResolver;
  private readonly projectIndex: ProjectTypeIndex;
  private readonly schemaCache: ProjectSchemaCache;
  private readonly dependencyIndex = new ProjectDependencyIndex();
  private rootDir: string | undefined;

  constructor(options: DocgenProjectOptions) {
    const { config, buildMode = "eagerAll", configHash = createConfigHash(config) } = options;

    this.config = config;
    this.configHash = configHash;
    this.resolver = new TypeResolver(config);
    this.projectIndex = new ProjectTypeIndex({
      config,
      resolver: this.resolver,
      configHash,
      buildMode,
    });
    this.schemaCache = new ProjectSchemaCache({ config, resolver: this.resolver });
    this.registerConfiguredTsconfig();
  }

  getConfig(): DocgenConfig {
    return this.config;
  }

  getConfigHash(): string {
    return this.configHash;
  }

  /**
   * Current resolver, source, and TypeScript project diagnostics. Diagnostics of an individual
   * schema build are returned with that build's result.
   */
  getDiagnostics(): DocgenProjectDiagnostic[] {
    return dedupeDiagnostics(this.resolver.getDiagnostics());
  }

  initialize(rootDir: string): DocgenProjectBuildResult[] {
    this.rootDir = normalizePath(resolvePath(rootDir));
    this.dependencyIndex.clear();
    this.registerConfiguredTsconfig();
    if (!this.config.tsconfig) {
      this.dependencyIndex.addConfigFile(resolvePath(this.rootDir, "tsconfig.json"));
    }
    this.schemaCache.clear();
    const entries = this.projectIndex.initialize(this.rootDir);
    return this.registerIndexedEntries(entries);
  }

  private processFile(filePath: string): DocgenProjectBuildResult[] {
    const result = this.projectIndex.processFile(normalizePath(filePath));
    for (const key of result.previousKeys) {
      this.dependencyIndex.clearKey(key);
      this.schemaCache.delete(key);
    }

    return this.registerIndexedEntries(result.entries);
  }

  private rebuildEntry(key: string): DocgenProjectBuildResult | undefined {
    this.dependencyIndex.clearKey(key);
    return this.trackBuildResult(this.schemaCache.rebuildEntry(key));
  }

  getSchemaBuildResult(options: DocgenProjectSchemaOptions): DocgenProjectBuildResult | undefined {
    const { sourceFile, typeName } = options;
    const key = this.getTypeKey({ filePath: sourceFile, typeName });
    if (!this.schemaCache.has(key) && !this.projectIndex.hasFile(sourceFile)) {
      this.processFile(sourceFile);
    }

    return this.trackBuildResult(this.schemaCache.ensureSchema(key));
  }

  getSchema(options: DocgenProjectSchemaOptions): DocSchema | undefined {
    return this.getSchemaBuildResult(options)?.schema;
  }

  refreshFile(filePath: string): DocgenProjectRefreshResult {
    const normalizedFile = normalizePath(resolvePath(filePath));
    return this.dependencyIndex.isConfigFile(normalizedFile) ||
      this.resolver.isProjectConfigFile(normalizedFile)
      ? this.refreshConfigFile(normalizedFile)
      : this.refreshSourceFile(normalizedFile);
  }

  getTypeKey(options: DocgenProjectTypeKeyOptions): string {
    return this.projectIndex.getTypeKey(options);
  }

  /**
   * Resolves a type a module exports, with the files that decide the answer: the ones traversed, or
   * the ones whose creation or change could make the type resolvable.
   */
  resolveImportedType(options: DocgenProjectResolveImportedTypeOptions): DocgenProjectImportedType {
    const { specifier, fromFile } = options;
    if (this.config.analysis === "checker") {
      const service = this.resolver.getProjectSemanticService(fromFile);
      return resolveSemanticExport(service, this.config, options);
    }
    const resolved = this.resolver.resolveImportedType(options);
    if (resolved) {
      return {
        status: "resolved",
        filePath: resolved.filePath,
        typeName: resolved.decl.id.name,
        deps: resolved.sourceFiles,
      };
    }
    const modulePath = this.resolver.resolveImportPath(specifier, fromFile);
    if (!modulePath) {
      return {
        status: "moduleUnresolved",
        deps: this.resolver.resolveMissingImportCandidates(specifier, fromFile),
      };
    }
    const deps = this.resolver.resolveImportedTypeDependencies(options);
    return { status: "symbolUnexported", deps: deps.length > 0 ? deps : [modulePath] };
  }

  dispose(): void {
    this.resolver.dispose();
  }

  private registerIndexedEntries(entries: ProjectTypeIndexEntry[]): DocgenProjectBuildResult[] {
    return entries.flatMap((entry) => {
      const result = this.schemaCache.register(entry);
      return result ? [this.trackBuildResult(result)] : [];
    });
  }

  private refreshSourceFile(filePath: string): DocgenProjectRefreshResult {
    const previousKeys = new Set(this.projectIndex.getFileKeys(filePath) ?? []);
    const dependents = new Set([...previousKeys, ...this.dependencyIndex.getDependents(filePath)]);
    if (this.resolver.invalidateFile(filePath)) {
      for (const key of this.schemaCache.getAttemptedKeys()) {
        dependents.add(key);
      }
    }
    const outcomes = new Map(
      [...dependents].flatMap((key) => {
        const outcome = this.schemaCache.getOutcome(key);
        return outcome === undefined ? [] : [[key, outcome] as const];
      }),
    );

    const processedBuilds =
      this.projectIndex.hasFile(filePath) ||
      (this.rootDir !== undefined && isProjectSourceFile(filePath, this.rootDir, this.config))
        ? this.processFile(filePath)
        : [];
    const currentKeys = new Set(this.projectIndex.getFileKeys(filePath) ?? []);
    const removedKeys = [...previousKeys].filter((key) => !currentKeys.has(key));
    const buildResults = [...processedBuilds];
    const rebuilt = new Set(buildResults.map((result) => result.key));

    for (const key of [...outcomes.keys()].sort()) {
      if (rebuilt.has(key) || !this.schemaCache.has(key)) {
        continue;
      }
      const result = this.rebuildEntry(key);
      if (result) {
        buildResults.push(result);
      }
    }

    const changed = buildResults
      .map(({ key }) => key)
      .filter((key) => outcomes.get(key) !== this.schemaCache.getOutcome(key));
    return {
      kind: "source",
      affectedKeys: [
        ...new Set([
          ...changed,
          ...removedKeys,
          ...[...currentKeys].filter((key) => !previousKeys.has(key)),
        ]),
      ].sort(),
      removedKeys: removedKeys.sort(),
      buildResults,
    };
  }

  private refreshConfigFile(filePath: string): DocgenProjectRefreshResult {
    const previousKeys = new Set(this.projectIndex.keys());
    const builtTargets = this.schemaCache.getBuiltTargets();
    const rootDir = this.rootDir ?? normalizePath(resolvePath(filePath, ".."));

    this.resolver.reloadProjectConfig();
    const buildResults = this.initialize(rootDir);
    const rebuilt = new Set(buildResults.map((result) => result.key));

    const builtFiles = [...new Set(builtTargets.map(({ filePath: source }) => source))].sort();
    for (const source of builtFiles) {
      if (this.projectIndex.hasFile(source)) {
        continue;
      }
      for (const result of this.processFile(source)) {
        buildResults.push(result);
        rebuilt.add(result.key);
      }
    }

    for (const key of builtTargets.map(({ key }) => key).sort()) {
      if (rebuilt.has(key) || !this.schemaCache.has(key)) {
        continue;
      }
      const result = this.rebuildEntry(key);
      if (result) {
        buildResults.push(result);
        rebuilt.add(key);
      }
    }

    const currentKeys = new Set(this.projectIndex.keys());

    return {
      kind: "config",
      affectedKeys: [...new Set([...previousKeys, ...currentKeys])].sort(),
      removedKeys: [...previousKeys].filter((key) => !currentKeys.has(key)).sort(),
      buildResults,
    };
  }

  /**
   * Indexes the dependencies of a freshly built result; cached results are already indexed.
   */
  private trackBuildResult<T extends DocgenProjectBuildResult | undefined>(result: T): T {
    if (!result?.rebuilt) {
      return result;
    }

    this.dependencyIndex.trackBuild(result.key, result.dependencies);
    return result;
  }

  private registerConfiguredTsconfig(): void {
    if (this.config.tsconfig) {
      this.dependencyIndex.addConfigFile(resolvePath(this.config.tsconfig));
    }
  }
}

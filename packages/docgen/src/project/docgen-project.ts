import { resolve as resolvePath } from "node:path";

import type { DocSchemaDependencyRecord } from "../graph/dependency-record-types";
import type { DocgenConfig } from "../public/config";
import type { ResolutionFallbackReason } from "../resolver/resolution-controller";
import type { DocSchema } from "../schema/doc-schema";
import type { DocgenProjectDiagnostic } from "../utils/diagnostics";
import type { DocgenProjectBuildResult } from "./project-schema-cache";
import type { ProjectIndexBuildMode, ProjectTypeIndexEntry } from "./project-type-index";

import { createConfigHash } from "../public/config";
import { TypeResolver } from "../resolver/resolver";
import { dedupeDiagnostics } from "../utils/diagnostics";
import { normalizePath } from "../utils/path-utils";
import { ProjectDependencyIndex } from "./project-dependency-index";
import { ProjectSchemaCache } from "./project-schema-cache";
import { ProjectTypeIndex } from "./project-type-index";

export type DocgenProjectBuildMode = ProjectIndexBuildMode;

export type { DocgenProjectDiagnostic } from "../utils/diagnostics";

export type DocgenProjectDependencyRecord = DocSchemaDependencyRecord;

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
   * Schema keys whose cached result may have changed.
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

export type DocgenProjectResolvedImportedType = {
  /**
   * Source file where the imported type declaration was found.
   */
  filePath: string;
  /**
   * Resolved declaration name, after export aliasing.
   */
  typeName: string;
  /**
   * Files traversed while resolving the imported type.
   */
  sourceFiles: string[];
};

export type DocgenProjectResolveImportPathOptions = {
  /**
   * Import specifier from the consuming module.
   */
  specifier: string;
  /**
   * File that owns the import declaration.
   */
  fromFile: string;
};

/**
 * Adapter-facing project facade for indexing, schema caching, resolver reuse, diagnostics,
 * dependency records, and semantic service lifecycle.
 */
export class DocgenProject {
  private readonly config: DocgenConfig;
  private readonly buildMode: DocgenProjectBuildMode;
  private readonly configHash: string;
  private readonly resolver: TypeResolver;
  private readonly projectIndex: ProjectTypeIndex;
  private readonly schemaCache: ProjectSchemaCache;
  private readonly dependencyIndex = new ProjectDependencyIndex();
  private rootDir: string | undefined;

  constructor(options: DocgenProjectOptions) {
    const { config, buildMode = "eagerAll", configHash = createConfigHash(config) } = options;

    this.config = config;
    this.buildMode = buildMode;
    this.configHash = configHash;
    this.resolver = new TypeResolver(config);
    this.projectIndex = this.createProjectIndex();
    this.schemaCache = this.createSchemaCache();
    this.registerConfiguredTsconfig();
  }

  getConfig(): DocgenConfig {
    return this.config;
  }

  getConfigHash(): string {
    return this.configHash;
  }

  getDiagnostics(): DocgenProjectDiagnostic[] {
    return dedupeDiagnostics([
      ...this.resolver.getDiagnostics(),
      ...this.schemaCache.getDiagnostics(),
    ]);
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
    return this.dependencyIndex.isConfigFile(normalizedFile)
      ? this.refreshConfigFile(normalizedFile)
      : this.refreshSourceFile(normalizedFile);
  }

  getTypeKey(options: DocgenProjectTypeKeyOptions): string {
    return this.projectIndex.getTypeKey(options);
  }

  resolveImportedTypeSource(
    options: DocgenProjectResolveImportedTypeOptions,
  ): DocgenProjectResolvedImportedType | undefined {
    const resolved = this.resolver.resolveImportedType(options);
    if (!resolved) {
      return undefined;
    }

    return {
      filePath: resolved.filePath,
      typeName: resolved.decl.id.name,
      sourceFiles: resolved.sourceFiles,
    };
  }

  resolveImportedTypeDependencies(options: DocgenProjectResolveImportedTypeOptions): string[] {
    return this.resolver.resolveImportedTypeDependencies(options);
  }

  resolveMissingImportCandidates(options: DocgenProjectResolveImportPathOptions): string[] {
    return this.resolver.resolveMissingImportCandidates(options.specifier, options.fromFile);
  }

  resolveImportPath(options: DocgenProjectResolveImportPathOptions): string | undefined {
    return this.resolver.resolveImportPath(options.specifier, options.fromFile);
  }

  dispose(): void {
    this.resolver.dispose();
  }

  private createProjectIndex(): ProjectTypeIndex {
    return new ProjectTypeIndex({
      config: this.config,
      resolver: this.resolver,
      configHash: this.configHash,
      buildMode: this.buildMode,
    });
  }

  private createSchemaCache(): ProjectSchemaCache {
    return new ProjectSchemaCache({
      config: this.config,
      resolver: this.resolver,
    });
  }

  private registerIndexedEntries(entries: ProjectTypeIndexEntry[]): DocgenProjectBuildResult[] {
    return entries.flatMap((entry) => {
      const result = this.schemaCache.register(entry);
      return result ? [this.trackRequiredBuildResult(result)] : [];
    });
  }

  private refreshSourceFile(filePath: string): DocgenProjectRefreshResult {
    const previousKeys = new Set(this.projectIndex.getFileKeys(filePath) ?? []);
    const affectedBefore = new Set(this.dependencyIndex.collectAffected(filePath, previousKeys));
    const builtBefore = new Set(this.schemaCache.getBuiltKeys());

    this.resolver.invalidateFile(filePath);
    const processedBuilds = shouldIndexProjectFile(filePath, this.projectIndex.hasFile(filePath))
      ? this.processFile(filePath)
      : [];
    const currentKeys = new Set(this.projectIndex.getFileKeys(filePath) ?? []);
    const removedKeys = [...previousKeys].filter((key) => !currentKeys.has(key));
    const affected = new Set([
      ...affectedBefore,
      ...currentKeys,
      ...this.dependencyIndex.collectAffected(filePath, currentKeys),
    ]);
    const buildResults = [...processedBuilds];
    const rebuilt = new Set(buildResults.map((result) => result.key));

    for (const key of [...affected].sort()) {
      if (!builtBefore.has(key) || rebuilt.has(key) || !this.schemaCache.has(key)) {
        continue;
      }
      const result = this.rebuildEntry(key);
      if (result) {
        buildResults.push(result);
      }
    }
    this.dependencyIndex.addRecoveryDependencies(
      removedKeys,
      [...affectedBefore].filter((key) => this.schemaCache.has(key)),
    );
    this.dependencyIndex.replaceFileRecoveryDependencies(
      filePath,
      [...affectedBefore].filter((key) => this.schemaCache.has(key)),
    );
    this.dependencyIndex.clearRecoveredTypes(currentKeys);

    return {
      kind: "source",
      affectedKeys: [...affected].sort(),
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

  private trackBuildResult(
    result: DocgenProjectBuildResult | undefined,
  ): DocgenProjectBuildResult | undefined {
    if (!result) {
      return undefined;
    }
    return this.trackRequiredBuildResult(result);
  }

  private trackRequiredBuildResult(result: DocgenProjectBuildResult): DocgenProjectBuildResult {
    if (!result.rebuilt) {
      return result;
    }

    this.dependencyIndex.trackBuild({
      key: result.key,
      dependencyRecords: result.dependencyRecords,
      createTypeKey: (filePath, typeName) => this.getTypeKey({ filePath, typeName }),
    });
    return result;
  }

  private registerConfiguredTsconfig(): void {
    if (this.config.tsconfig) {
      this.dependencyIndex.addConfigFile(resolvePath(this.config.tsconfig));
    }
  }
}

const shouldIndexProjectFile = (filePath: string, indexed: boolean): boolean => {
  if (indexed) {
    return true;
  }
  return !filePath.endsWith(".d.ts") && (filePath.endsWith(".ts") || filePath.endsWith(".tsx"));
};

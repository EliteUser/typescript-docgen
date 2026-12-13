import { basename, resolve as resolvePath } from "node:path";

import type { DocgenConfig } from "../config";
import type { DocSchema } from "../schema";
import type { DocgenProjectDiagnostic } from "../utils";
import type {
  DocgenProjectImportedType,
  DocgenProjectOptions,
  DocgenProjectRefreshResult,
  DocgenProjectResolveImportedTypeOptions,
  DocgenProjectSchemaOptions,
  DocgenProjectTypeKeyOptions,
} from "./docgen-project.types";
import type { ImportRecord } from "./project-disk-cache.types";
import type { DocgenProjectBuildResult } from "./project-schema-cache.types";

import { createConfigHash } from "../config";
import { TypeResolver } from "../resolver";
import { resolveSemanticExport } from "../semantic";
import { dedupeDiagnostics, normalizePath } from "../utils";
import { ProjectDependencyIndex } from "./project-dependency-index";
import { ProjectDiskCache } from "./project-disk-cache";
import { ProjectSchemaCache } from "./project-schema-cache";

/**
 * Adapter-facing project facade for schema caching, resolver reuse, diagnostics, dependencies, and
 * semantic service lifecycle.
 */
export class DocgenProject {
  private readonly config: DocgenConfig;
  private readonly configHash: string;
  private readonly resolver: TypeResolver;
  private readonly schemaCache: ProjectSchemaCache;
  private readonly dependencyIndex = new ProjectDependencyIndex();
  private readonly diskCache: ProjectDiskCache | undefined;
  /**
   * Resolved imports, by importing file, specifier and name, until a file they depend on changes.
   */
  private readonly imports = new Map<string, ImportRecord>();

  constructor(options: DocgenProjectOptions) {
    const { config, cacheDir } = options;

    this.config = config;
    this.configHash = createConfigHash(config);
    this.resolver = new TypeResolver(config);
    this.diskCache = cacheDir
      ? new ProjectDiskCache({
          cacheDir,
          config,
          resolver: this.resolver,
        })
      : undefined;
    this.schemaCache = new ProjectSchemaCache({
      config,
      resolver: this.resolver,
      dependencyIndex: this.dependencyIndex,
      diskCache: this.diskCache,
    });
  }

  getConfigHash(): string {
    return this.configHash;
  }

  /**
   * Current TypeScript project diagnostics and syntax errors of the files builds have used.
   * Diagnostics of an individual schema build are returned with that build's result.
   */
  getDiagnostics(): DocgenProjectDiagnostic[] {
    return dedupeDiagnostics(this.resolver.getDiagnostics(!this.diskCache?.isSetupRestored()));
  }

  /**
   * Undefined when the file has no such type and nothing is wrong with it.
   */
  getSchemaBuildResult(options: DocgenProjectSchemaOptions): DocgenProjectBuildResult | undefined {
    const { sourceFile, typeName } = options;

    const key = this.getTypeKey({
      filePath: sourceFile,
      typeName,
    });
    const result = this.schemaCache.ensureSchema(key, {
      filePath: normalizePath(sourceFile),
      typeName,
    });

    return result.schema || result.diagnostics.length > 0 ? result : undefined;
  }

  getSchema(options: DocgenProjectSchemaOptions): DocSchema | undefined {
    return this.getSchemaBuildResult(options)?.schema;
  }

  refreshFile(filePath: string): DocgenProjectRefreshResult {
    const normalizedFile = normalizePath(resolvePath(filePath));
    this.diskCache?.invalidate(normalizedFile);

    return this.isConfigFile(normalizedFile)
      ? this.refreshConfigFile()
      : this.refreshSourceFile(normalizedFile);
  }

  getTypeKey(options: DocgenProjectTypeKeyOptions): string {
    const { filePath, typeName } = options;

    return `${this.configHash}:${normalizePath(filePath)}:${typeName}`;
  }

  /**
   * Resolves a type a module exports, with the files that decide the answer: the ones traversed, or
   * the ones whose creation or change could make the type resolvable.
   */
  resolveImportedType(options: DocgenProjectResolveImportedTypeOptions): DocgenProjectImportedType {
    const { specifier, importedName } = options;

    const fromFile = normalizePath(resolvePath(options.fromFile));
    const key = JSON.stringify([fromFile, specifier, importedName]);
    const known = this.imports.get(key) ?? this.diskCache?.getImport(key);

    if (known) {
      this.imports.set(key, known);

      return known.result;
    }

    const service = this.resolver.getProjectSemanticService(fromFile);
    const result = resolveSemanticExport({
      service,
      config: this.config,
      ...options,
    });

    if (result.status === "resolved") {
      const record: ImportRecord = {
        fromFile,
        result,
        dependencies: [
          ...new Set([...result.deps, ...this.resolver.getProjectConfigDependencies(fromFile)]),
        ],
      };
      this.imports.set(key, record);
      this.diskCache?.recordImport(key, record);
    }

    return result;
  }

  dispose(): void {
    this.diskCache?.dispose();
    this.resolver.dispose();
  }

  /**
   * The configured tsconfig is a configuration file before it is loaded. Without one, a new
   * `tsconfig.json` can become the nearest one of any file.
   */
  private isConfigFile(filePath: string): boolean {
    const { tsconfig } = this.config;

    return (
      this.resolver.isProjectConfigFile(filePath) ||
      Boolean(this.diskCache?.isConfigFile(filePath)) ||
      (tsconfig
        ? filePath === normalizePath(resolvePath(tsconfig))
        : basename(filePath) === "tsconfig.json")
    );
  }

  private refreshSourceFile(filePath: string): DocgenProjectRefreshResult {
    const dependents = this.dependencyIndex.getDependents(filePath);

    /* A restored session judges ambient files before TypeScript is loaded. */
    const isAmbient =
      this.resolver.invalidateFile(filePath) ||
      Boolean(this.diskCache?.mayDeclareAmbientTypes(filePath));
    const dropped = [...this.imports].filter(([, record]) => {
      return isAmbient || record.dependencies.includes(filePath);
    });

    for (const [key] of dropped) {
      this.imports.delete(key);
    }

    if (isAmbient) {
      this.diskCache?.clear();

      for (const key of this.schemaCache.getAttemptedKeys()) {
        dependents.add(key);
      }
    }

    const changedKeys = this.rebuild([...dependents]);

    return {
      kind: "source",
      affectedKeys: [...new Set([...changedKeys, ...this.findMovedImports(dropped)])].sort(),
    };
  }

  private refreshConfigFile(): DocgenProjectRefreshResult {
    this.diskCache?.clear();
    this.imports.clear();
    this.resolver.reloadProjectConfig();
    const keys = this.schemaCache.getAttemptedKeys().sort();

    for (const key of keys) {
      this.schemaCache.rebuildEntry(key);
    }

    return {
      kind: "config",
      affectedKeys: keys,
    };
  }

  /**
   * Keys of the types the dropped imports led to, for those that now lead elsewhere or nowhere:
   * their consumers asked for the type through the import, not for the type itself.
   */
  private findMovedImports(dropped: [string, ImportRecord][]): string[] {
    return dropped.flatMap(([key, { fromFile, result: previous }]) => {
      const [, specifier, importedName] = JSON.parse(key) as [string, string, string];
      const next = this.resolveImportedType({
        fromFile,
        specifier,
        importedName,
      });
      const isSameTarget =
        next.status === "resolved" &&
        next.filePath === previous.filePath &&
        next.typeName === previous.typeName;

      return isSameTarget
        ? []
        : [
            this.getTypeKey({
              filePath: previous.filePath,
              typeName: previous.typeName,
            }),
          ];
    });
  }

  /**
   * Rebuilds the keys and returns those whose outcome changed.
   */
  private rebuild(keys: string[]): string[] {
    const sorted = [...keys].sort();
    const outcomes = new Map(sorted.map((key) => [key, this.schemaCache.getOutcome(key)]));

    for (const key of sorted) {
      this.schemaCache.rebuildEntry(key);
    }

    return sorted.filter((key) => outcomes.get(key) !== this.schemaCache.getOutcome(key));
  }
}

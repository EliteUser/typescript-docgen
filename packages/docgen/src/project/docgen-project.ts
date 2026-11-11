import { basename, resolve as resolvePath } from "node:path";

import type { DocgenConfig } from "../public/config";
import type { DocSchema } from "../schema/doc-schema";
import type { SemanticExportedType } from "../semantic/semantic-exports";
import type { DocgenProjectDiagnostic } from "../utils/diagnostics";
import type { DocgenProjectBuildResult } from "./project-schema-cache";

import { createConfigHash } from "../public/config";
import { TypeResolver } from "../resolver/resolver";
import { resolveSemanticExport } from "../semantic/semantic-exports";
import { dedupeDiagnostics } from "../utils/diagnostics";
import { normalizePath } from "../utils/path-utils";
import { ProjectDependencyIndex } from "./project-dependency-index";
import { type ImportRecord, ProjectDiskCache } from "./project-disk-cache";
import { ProjectSchemaCache } from "./project-schema-cache";

export type { DocgenProjectDiagnostic } from "../utils/diagnostics";

export type { DocgenProjectBuildResult } from "./project-schema-cache";

export type DocgenProjectOptions = {
  /**
   * Resolved docgen configuration used by all project services.
   */
  config: DocgenConfig;
  /**
   * Directory for schemas kept between runs, such as Vite's `cacheDir`. A schema whose files did
   * not change is then served without loading TypeScript. Without it nothing is kept.
   */
  cacheDir?: string;
};

export type DocgenProjectRefreshResult = {
  /**
   * Whether a source file or tracked TypeScript configuration triggered the refresh.
   */
  kind: "source" | "config";
  /**
   * Schema keys whose result a consumer would see change: rebuilt to a different schema or
   * diagnostics. A configuration refresh reports every key.
   */
  affectedKeys: string[];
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
      ? new ProjectDiskCache({ cacheDir, config, resolver: this.resolver })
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
    const key = this.getTypeKey({ filePath: sourceFile, typeName });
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
    for (const [key, record] of this.imports) {
      if (record.dependencies.includes(normalizedFile)) this.imports.delete(key);
    }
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
    const result = resolveSemanticExport(service, this.config, options);
    if (result.status === "resolved") {
      // A resolved import also changes when a path tried before the one found appears.
      const record: ImportRecord = {
        fromFile,
        result,
        dependencies: [
          ...new Set([
            ...result.deps,
            ...service.resolveModule(specifier, fromFile).candidates,
            ...this.resolver.getProjectConfigDependencies(fromFile),
          ]),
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
    // A restored session judges ambient files before TypeScript is loaded.
    if (
      this.resolver.invalidateFile(filePath) ||
      Boolean(this.diskCache?.mayDeclareAmbientTypes(filePath))
    ) {
      this.diskCache?.clear();
      this.imports.clear();
      for (const key of this.schemaCache.getAttemptedKeys()) {
        dependents.add(key);
      }
    }
    return { kind: "source", affectedKeys: this.rebuild([...dependents]) };
  }

  private refreshConfigFile(): DocgenProjectRefreshResult {
    this.diskCache?.clear();
    this.imports.clear();
    this.resolver.reloadProjectConfig();
    const keys = this.schemaCache.getAttemptedKeys();
    this.rebuild(keys);
    return { kind: "config", affectedKeys: keys.sort() };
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

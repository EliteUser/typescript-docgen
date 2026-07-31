import type { DocSchemaDependencyRecord } from "../graph/dependency-record-types";
import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { ResolutionFallbackReason } from "../resolver/resolution-controller";
import type { TypeResolver } from "../resolver/resolver";
import type { DocSchema } from "../schema/doc-schema";
import type { ProjectTypeIndexEntry } from "./project-type-index";

import { buildDocSchema } from "../schema/schema-build";
import { dedupeDiagnostics } from "../utils/diagnostics";

type ProjectSchemaCacheEntry = {
  /**
   * Source file that owns the cached type declaration.
   */
  filePath: string;
  /**
   * Cached type declaration name.
   */
  typeName: string;
  /**
   * Lazily or eagerly built full doc schema, including related entries.
   */
  schema: DocSchema | undefined;
  fallbackReason: ResolutionFallbackReason | undefined;
  /**
   * Dependency records produced with the cached schema.
   */
  dependencyRecords: DocSchemaDependencyRecord[];
  /**
   * Diagnostics produced while building the cached schema.
   */
  diagnostics: ResolverDiagnostic[];
};

export type DocgenProjectBuildResult = {
  /**
   * Registry/cache key that was requested.
   */
  key: string;
  /**
   * Built full doc schema when resolution succeeds.
   */
  schema?: DocSchema;
  fallbackReason?: ResolutionFallbackReason;
  /**
   * Schema dependency records collected during the build.
   */
  dependencyRecords: DocSchemaDependencyRecord[];
  /**
   * Resolver and semantic setup diagnostics collected during the build.
   */
  diagnostics: ResolverDiagnostic[];
  /**
   * Whether this result came from rebuilding rather than an existing cache hit.
   */
  rebuilt: boolean;
};

export type ProjectSchemaCacheOptions = {
  /**
   * Resolved docgen configuration used for schema generation.
   */
  config: DocgenConfig;
  /**
   * Resolver whose parse cache and semantic service should be reused.
   */
  resolver: TypeResolver;
};

/**
 * Adapter-neutral cache for docgen schema entries.
 *
 * Bundler adapters own consumers and module invalidation, while this cache owns schema entry state,
 * resolver reuse, and lazy/eager schema construction.
 */
export class ProjectSchemaCache {
  private readonly config: DocgenConfig;
  private readonly resolver: TypeResolver;
  private readonly entries = new Map<string, ProjectSchemaCacheEntry>();

  constructor(options: ProjectSchemaCacheOptions) {
    const { config, resolver } = options;

    this.config = config;
    this.resolver = resolver;
  }

  getBuiltKeys(): string[] {
    return [...this.entries].filter(([, entry]) => entry.schema !== undefined).map(([key]) => key);
  }

  getDiagnostics(): ResolverDiagnostic[] {
    return dedupeDiagnostics([...this.entries.values()].flatMap((entry) => entry.diagnostics));
  }

  register(entry: ProjectTypeIndexEntry): DocgenProjectBuildResult | undefined {
    this.entries.set(entry.key, {
      schema: undefined,
      fallbackReason: undefined,
      dependencyRecords: [],
      diagnostics: [],
      filePath: entry.filePath,
      typeName: entry.typeName,
    });

    if (entry.startup) {
      return this.rebuildEntry(entry.key);
    }

    return undefined;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  ensureSchema(key: string): DocgenProjectBuildResult | undefined {
    const cached = this.entries.get(key);
    if (!cached) {
      return undefined;
    }

    if (cached.schema) {
      return {
        key,
        schema: cached.schema,
        fallbackReason: cached.fallbackReason,
        dependencyRecords: cached.dependencyRecords,
        diagnostics: cached.diagnostics,
        rebuilt: false,
      };
    }

    return this.rebuildEntry(key);
  }

  rebuildEntry(key: string): DocgenProjectBuildResult | undefined {
    const cached = this.entries.get(key);
    if (!cached) {
      return undefined;
    }

    const parsed = this.resolver.parseFileCached(cached.filePath);
    if (!parsed) {
      const next: ProjectSchemaCacheEntry = {
        ...cached,
        schema: undefined,
        fallbackReason: undefined,
        dependencyRecords: [],
        diagnostics: this.resolver.getDiagnostics(),
      };

      this.entries.set(key, next);

      return {
        key,
        schema: undefined,
        fallbackReason: undefined,
        dependencyRecords: [],
        diagnostics: next.diagnostics,
        rebuilt: true,
      };
    }

    const generation = buildDocSchema({
      parsed,
      typeName: cached.typeName,
      filePath: cached.filePath,
      config: this.config,
      resolver: this.resolver,
    });
    const { schema } = generation;
    const hasEntry = schema.entries.length > 0;
    const next: ProjectSchemaCacheEntry = {
      ...cached,
      schema: hasEntry ? schema : undefined,
      fallbackReason: generation.fallbackReason,
      dependencyRecords: generation.dependencyRecords,
      diagnostics: generation.diagnostics,
    };

    this.entries.set(key, next);

    return {
      key,
      schema: next.schema,
      fallbackReason: next.fallbackReason,
      dependencyRecords: next.dependencyRecords,
      diagnostics: next.diagnostics,
      rebuilt: true,
    };
  }

  clear(): void {
    this.entries.clear();
  }
}

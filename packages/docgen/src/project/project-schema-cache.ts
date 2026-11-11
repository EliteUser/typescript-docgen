import type { DocgenConfig } from "../public/config";
import type { TypeResolver } from "../resolver/resolver";
import type { DocSchema } from "../schema/doc-schema";
import type { ResolverDiagnostic } from "../utils/diagnostics";
import type { ProjectDependencyIndex } from "./project-dependency-index";
import type { ProjectDiskCache } from "./project-disk-cache";

import { buildDocSchema } from "../schema/schema-build";

export type SchemaTarget = {
  /**
   * Source file that owns the type declaration.
   */
  filePath: string;
  /**
   * Type declaration name.
   */
  typeName: string;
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
  /**
   * Files a change in which can change this result, including missing ones it looked for and the
   * TypeScript configuration.
   */
  dependencies: string[];
  /**
   * Resolver and semantic setup diagnostics collected during the build.
   */
  diagnostics: ResolverDiagnostic[];
};

/**
 * Adapter-neutral cache for docgen schema entries.
 *
 * Bundler adapters own consumers and module invalidation, while this cache owns schema entry state,
 * resolver reuse, and lazy schema construction. A build that found nothing stays here: it knows the
 * files that could make it succeed.
 */
export class ProjectSchemaCache {
  private readonly config: DocgenConfig;
  private readonly resolver: TypeResolver;
  private readonly dependencyIndex: ProjectDependencyIndex;
  private readonly diskCache: ProjectDiskCache | undefined;
  private readonly entries = new Map<
    string,
    { target: SchemaTarget; result: DocgenProjectBuildResult }
  >();

  constructor(options: {
    config: DocgenConfig;
    resolver: TypeResolver;
    dependencyIndex: ProjectDependencyIndex;
    diskCache?: ProjectDiskCache;
  }) {
    const { config, resolver, dependencyIndex, diskCache } = options;

    this.config = config;
    this.resolver = resolver;
    this.dependencyIndex = dependencyIndex;
    this.diskCache = diskCache;
  }

  /**
   * The keys a build was attempted for, which a consumer may have seen the outcome of.
   */
  getAttemptedKeys(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * What a consumer of the key can observe, as text to compare. Undefined until a build is
   * attempted.
   */
  getOutcome(key: string): string | undefined {
    const result = this.entries.get(key)?.result;
    return result && JSON.stringify([result.schema, result.diagnostics]);
  }

  ensureSchema(key: string, target: SchemaTarget): DocgenProjectBuildResult {
    const cached = this.entries.get(key)?.result;
    if (cached?.schema) {
      return cached;
    }
    const restored = this.diskCache?.get(key);
    if (restored) {
      this.entries.set(key, restored);
      this.dependencyIndex.trackBuild(key, restored.result.dependencies);
      return restored.result;
    }
    return this.build(key, target);
  }

  /**
   * Rebuilds a key a build was attempted for.
   */
  rebuildEntry(key: string): void {
    const cached = this.entries.get(key);
    if (cached) {
      this.build(key, cached.target);
    }
  }

  private build(key: string, target: SchemaTarget): DocgenProjectBuildResult {
    const { schema, dependencies, diagnostics } = buildDocSchema({
      ...target,
      config: this.config,
      resolver: this.resolver,
    });
    const result: DocgenProjectBuildResult = {
      key,
      schema: schema.entries.length > 0 ? schema : undefined,
      dependencies,
      diagnostics,
    };
    this.entries.set(key, { target, result });
    this.dependencyIndex.trackBuild(key, dependencies);
    this.diskCache?.recordBuild(key, target, result);
    return result;
  }
}

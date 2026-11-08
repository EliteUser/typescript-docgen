import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { ResolutionFallbackReason } from "../resolver/resolution-controller";
import type { TypeResolver } from "../resolver/resolver";
import type { DocSchema } from "../schema/doc-schema";
import type { ProjectTypeIndexEntry } from "./project-type-index";

import { buildDocSchema } from "../schema/schema-build";
import { dedupeDiagnostics } from "../utils/diagnostics";

type CachedSchemaResult = Omit<DocgenProjectBuildResult, "key" | "rebuilt">;

type ProjectSchemaCacheEntry = {
  /**
   * Source file that owns the cached type declaration.
   */
  filePath: string;
  /**
   * Cached type declaration name.
   */
  typeName: string;
  result?: CachedSchemaResult;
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
   * Files a change in which can change this result, including missing ones it looked for and the
   * TypeScript configuration.
   */
  dependencies: string[];
  /**
   * Resolver and semantic setup diagnostics collected during the build.
   */
  diagnostics: ResolverDiagnostic[];
  /**
   * Whether this result came from rebuilding rather than an existing cache hit.
   */
  rebuilt: boolean;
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

  constructor(options: { config: DocgenConfig; resolver: TypeResolver }) {
    const { config, resolver } = options;

    this.config = config;
    this.resolver = resolver;
  }

  getBuiltTargets(): Array<{ key: string; filePath: string; typeName: string }> {
    return [...this.entries].flatMap(([key, entry]) =>
      entry.result?.schema ? [{ key, filePath: entry.filePath, typeName: entry.typeName }] : [],
    );
  }

  /**
   * The keys a build was attempted for, which a consumer may have seen the outcome of.
   */
  getAttemptedKeys(): string[] {
    return [...this.entries].flatMap(([key, entry]) => (entry.result ? [key] : []));
  }

  /**
   * What a consumer of the key can observe, as text to compare. Undefined until a build is
   * attempted.
   */
  getOutcome(key: string): string | undefined {
    const result = this.entries.get(key)?.result;
    return result && JSON.stringify([result.schema, result.diagnostics]);
  }

  register(entry: ProjectTypeIndexEntry): DocgenProjectBuildResult | undefined {
    this.entries.set(entry.key, {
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

    if (cached.result?.schema) {
      return {
        key,
        ...cached.result,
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

    const { value: parsed, diagnostics } = this.resolver.collect(() =>
      this.resolver.parseFileCached(cached.filePath),
    );
    if (!parsed) {
      const result: CachedSchemaResult = {
        schema: undefined,
        fallbackReason: undefined,
        dependencies: [],
        diagnostics: dedupeDiagnostics([...this.resolver.getSetupDiagnostics(), ...diagnostics]),
      };
      cached.result = result;
      return { key, ...result, rebuilt: true };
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
    const result: CachedSchemaResult = {
      schema: hasEntry ? schema : undefined,
      fallbackReason: generation.fallbackReason,
      dependencies: generation.dependencies,
      diagnostics: generation.diagnostics,
    };
    cached.result = result;
    return { key, ...result, rebuilt: true };
  }

  clear(): void {
    this.entries.clear();
  }
}

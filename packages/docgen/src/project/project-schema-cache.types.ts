import type { DocSchema } from "../schema";
import type { ResolverDiagnostic } from "../utils";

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
 * A build and the target it was built for.
 */
export type SchemaEntry = {
  target: SchemaTarget;
  result: DocgenProjectBuildResult;
};

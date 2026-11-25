import { resolve } from "node:path";

import type { DocgenProjectDiagnostic } from "../project/docgen-project";
import type { DocSchema } from "../schema/doc-schema";
import type { DocgenConfig } from "./config";

import { TypeResolver } from "../resolver/resolver";
import { buildDocSchema } from "../schema/schema-build";
import { normalizePath } from "../utils/path-utils";
import { resolveConfig } from "./config";

export type GetDocsTarget = {
  /**
   * Import specifier resolved from the calling file.
   */
  path: string;
  /**
   * Exported type name to document.
   */
  symbol: string;
};

export type GetDocsBatchEntry<TTarget extends GetDocsTarget> = Omit<
  TTarget,
  keyof GetDocsTarget
> & {
  /**
   * Generated docgen schema for this target.
   */
  docs: DocSchema;
};

export type GetDocsBatchResult<TTargets extends readonly GetDocsTarget[]> = {
  readonly [TIndex in keyof TTargets]: TTargets[TIndex] extends GetDocsTarget
    ? GetDocsBatchEntry<TTargets[TIndex]>
    : never;
};

export type GetDocs = {
  <_T>(): DocSchema;
  (target: GetDocsTarget): DocSchema;
  <const TTargets extends readonly GetDocsTarget[]>(
    targets: TTargets,
  ): GetDocsBatchResult<TTargets>;
};

export const getDocs: GetDocs = () => {
  throw new Error(
    "getDocs() must be compiled away by @synthfall/typescript-docgen-vite. " +
      "Ensure the plugin is configured in your vite.config.ts.",
  );
};

export type GenerateDocsFromSourceOptions = {
  /**
   * Source text that contains the requested type.
   */
  source: string;
  /**
   * Type name to generate schema for.
   */
  typeName: string;
  /**
   * Optional source file name for diagnostics and source locations.
   */
  fileName?: string;
  /**
   * Docgen config overrides for this generation.
   */
  config?: Partial<DocgenConfig>;
};

export const generateDocsFromSource = (options: GenerateDocsFromSourceOptions): DocSchema => {
  return generateDocsResultFromSource(options).schema;
};

type GenerateDocsOptions = {
  /**
   * Source file path that contains the requested type.
   */
  filePath: string;
  /**
   * Type name to generate schema for.
   */
  typeName: string;
  /**
   * Docgen config overrides for this generation.
   */
  config?: Partial<DocgenConfig>;
};

export const generateDocs = (options: GenerateDocsOptions): DocSchema => {
  return generateDocsResult({ ...options, filePath: resolve(options.filePath) }).schema;
};
export type DocGenerationResult = {
  /**
   * Generated JSON-compatible documentation schema.
   */
  schema: DocSchema;
  /**
   * Files a change in which can change this result, including missing ones it looked for and the
   * TypeScript configuration.
   */
  dependencies: string[];
  /**
   * Resolver and semantic diagnostics produced during generation.
   */
  diagnostics: DocgenProjectDiagnostic[];
};

export const generateDocsResultFromSource = (
  options: GenerateDocsFromSourceOptions,
): DocGenerationResult =>
  generateDocsResult({
    filePath: options.fileName ?? "anonymous.ts",
    typeName: options.typeName,
    config: options.config,
    sourceText: options.source,
  });

/**
 * One generation in a TypeScript project of its own. A single generation has nothing to recover: a
 * source it cannot use is an error, not an outcome.
 */
export const generateDocsResult = (options: {
  filePath: string;
  typeName: string;
  config?: Partial<DocgenConfig>;
  sourceText?: string;
}): DocGenerationResult => {
  const { filePath, typeName, sourceText } = options;
  const config = resolveConfig(options.config);
  const resolver = new TypeResolver(config);
  try {
    const { schema, dependencies, diagnostics } = buildDocSchema({
      filePath,
      typeName,
      config,
      resolver,
      sourceText,
    });
    const failure = diagnostics.find(
      ({ code, filePath: failedFile }) =>
        code.startsWith("source-") && failedFile === normalizePath(filePath),
    );
    if (failure) {
      throw new Error(
        failure.code === "source-parse-failed"
          ? `Parse errors in ${filePath}:\n${failure.cause}`
          : `${failure.message} ${failure.cause}`,
      );
    }
    return { schema, dependencies, diagnostics };
  } finally {
    resolver.dispose();
  }
};

import type { DocgenConfig } from "../config";
import type { DocSchema } from "../schema";
import type { DocgenProjectDiagnostic } from "../utils";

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
  keyof GetDocsTarget | "docs"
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
  <_TType>(): DocSchema;
  (target: GetDocsTarget): DocSchema;
  <const TTargets extends readonly GetDocsTarget[]>(
    targets: TTargets,
  ): GetDocsBatchResult<TTargets>;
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
   *
   * @default "anonymous.ts"
   */
  fileName?: string;

  /**
   * Docgen config overrides for this generation.
   */
  config?: Partial<DocgenConfig>;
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

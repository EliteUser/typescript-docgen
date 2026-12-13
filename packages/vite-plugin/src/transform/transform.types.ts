import type { DocgenProjectImportedType } from "@synthfall/typescript-docgen";
import type { SourceMap } from "magic-string";

import type { TypeRegistry } from "../registry";

export type ScriptLang = "ts" | "tsx" | "js" | "jsx";

export type TransformResult = {
  code: string;
  map: SourceMap;
  deps: string[];
};

export type TransformEdit = {
  start: number;
  end: number;
  content: string;
};

export type TransformPlan = {
  edits: TransformEdit[];
  deps: string[];
};

export type TransformCompiler = Pick<
  TypeRegistry,
  | "resolveImportedType"
  | "getConfigHash"
  | "getDiagnostics"
  | "getSchemaBuildResult"
  | "toClientSchema"
  | "registerConsumer"
  | "registerConsumerModule"
  | "registerFileDependency"
>;

export type TransformOptions = {
  compiler: TransformCompiler;
  failOnUnresolved?: boolean;
  onUnresolved?: (messages: string[]) => void;
  outputMode?: "inline" | "virtual";
  allocateVirtualBinding?: () => string;
};

export type TransformGetDocsOptions = {
  /**
   * Module source text to transform.
   */
  code: string;

  /**
   * Absolute or Vite-normalized module id for the source text.
   */
  id: string;

  /**
   * Explicit parser language for source slices such as Vue SFC script blocks; otherwise the parser
   * infers it from `id`.
   */
  lang?: ScriptLang;
  options: TransformOptions;
};

/**
 * One-based position in the module source.
 */
export type SourcePosition = {
  line: number;
  column: number;
};

/**
 * Why an imported type did not resolve.
 */
export type ImportedTypeStatus = Exclude<DocgenProjectImportedType["status"], "resolved">;

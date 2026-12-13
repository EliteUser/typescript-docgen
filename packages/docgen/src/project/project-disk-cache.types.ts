import type { SemanticExportedType } from "../semantic";

/**
 * A resolved import with every file that can change the answer, the configuration included.
 */
export type ImportRecord = {
  fromFile: string;
  result: Extract<SemanticExportedType, { status: "resolved" }>;
  dependencies: string[];
};

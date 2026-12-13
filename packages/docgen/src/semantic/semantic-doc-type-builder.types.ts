import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../config";
import type { SemanticReferenceLinks } from "./semantic-reference.types";

export type SemanticResolverContext = {
  /**
   * TypeScript namespace used for checker and syntax guards.
   */
  ts: typeof TypeScript;

  /**
   * Active checker bound to the semantic program.
   */
  checker: TypeScript.TypeChecker;

  /**
   * Source root used as a fallback provenance location.
   */
  rootFile: string;

  /**
   * Effective docgen config used by semantic conversion.
   */
  config: DocgenConfig;

  /**
   * Declarations of the documented type.
   */
  targetDeclarations: ReadonlySet<TypeScript.Node>;
  links: SemanticReferenceLinks;
};

import type * as TypeScript from "typescript";

import type { ResolverDiagnostic } from "../utils";

export type SemanticTargetDeclaration =
  | TypeScript.InterfaceDeclaration
  | TypeScript.TypeAliasDeclaration
  | TypeScript.EnumDeclaration;

/**
 * State of the references seen while building one schema.
 */
export type SemanticReferenceLinks = {
  program: TypeScript.Program;

  /**
   * The documented file goes by the path the caller gave, which may name an in-memory source.
   */
  rootSourceFile: TypeScript.SourceFile;
  rootFile: string;

  /**
   * Target symbols by target key. Only the entries that survive filtering decide which of them
   * become related types.
   */
  symbols: Map<string, TypeScript.Symbol>;

  /**
   * Imports whose module does not resolve, by importer and specifier.
   */
  missingModules: Map<string, ResolverDiagnostic>;
};

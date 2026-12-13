import type { DocgenConfig } from "../config";
import type { SemanticExportedType } from "../semantic";

export type DocgenProjectOptions = {
  /**
   * Resolved docgen configuration used by all project services.
   */
  config: DocgenConfig;

  /**
   * Directory for schemas kept between runs, such as Vite's `cacheDir`. A schema whose files did
   * not change is then served without loading TypeScript. Without it nothing is kept.
   */
  cacheDir?: string;
};

export type DocgenProjectRefreshResult = {
  /**
   * Whether a source file or tracked TypeScript configuration triggered the refresh.
   */
  kind: "source" | "config";

  /**
   * Schema keys whose result a consumer would see change: rebuilt to a different schema or
   * diagnostics, or the type an import resolved to when it now resolves elsewhere or not at all. A
   * configuration refresh reports every key.
   */
  affectedKeys: string[];
};

export type DocgenProjectTypeKeyOptions = {
  /**
   * Source file that owns the type declaration.
   */
  filePath: string;

  /**
   * Type declaration name.
   */
  typeName: string;
};

export type DocgenProjectSchemaOptions = {
  /**
   * Source file where the requested type is declared.
   */
  sourceFile: string;

  /**
   * Requested type name.
   */
  typeName: string;
};

export type DocgenProjectResolveImportedTypeOptions = {
  /**
   * Import specifier from the consuming module.
   */
  specifier: string;

  /**
   * Imported type name to resolve.
   */
  importedName: string;

  /**
   * File that owns the import declaration.
   */
  fromFile: string;
};

export type DocgenProjectImportedType = SemanticExportedType;

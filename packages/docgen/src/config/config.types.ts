import type { DocEntry, DocProperty, DocTagValue } from "../schema";
import type { DocgenPresetName } from "./config-presets.types";

export type PropFilterContext = {
  /**
   * Property name being evaluated by the filter.
   */
  propertyName: string;

  /**
   * Entry name that owns the property.
   */
  ownerName: string;

  /**
   * Entry kind that owns the property.
   */
  ownerKind: DocEntry["kind"];

  /**
   * Source file where the property declaration was found.
   */
  sourceFile: string;

  /**
   * Root file for the requested documented type.
   */
  rootFile: string;

  /**
   * Whether the property came from inherited or composed declarations.
   */
  inherited: boolean;

  /**
   * Whether the property is declared in an installed package (`node_modules`) rather than in the
   * project.
   */
  external: boolean;

  /**
   * Parsed JSDoc tags available on the property.
   */
  tags: Record<string, DocTagValue>;
};

export type DocTagParser = (value: string) => DocTagValue;

export type DocgenConfig = {
  /**
   * Built-in ignore/filter/display preset names to apply.
   *
   * @default ["typescript", "react", "dom"]
   */
  presets: DocgenPresetName[];

  /**
   * Type names that should remain references instead of being expanded, matched by name wherever
   * they are declared, including the name an import gives the type. Preset names apply separately
   * and only to types declared outside the project.
   *
   * @default [ ]
   */
  ignoreTypes: string[];

  /**
   * How deep nested anonymous objects expand before showing as unresolved text. Named types stay
   * references at any depth.
   *
   * @default 3
   */
  maxDepth: number;

  /**
   * Policy for types declared outside the project source tree.
   *
   * @default "reference"
   */
  externalTypes: "ignore" | "reference" | "resolve";

  /**
   * Explicit tsconfig path used for module resolution and semantic analysis.
   */
  tsconfig: string | undefined;

  /**
   * Custom JSDoc tag parsers keyed by tag name.
   *
   * @default {}
   */
  tags: Record<string, DocTagParser>;

  /**
   * User property filter invoked recursively after built-in filtering decisions. Nested calls
   * retain the top-level documented entry as ownerName/ownerKind.
   */
  propFilter: ((prop: DocProperty, context: PropFilterContext) => boolean) | undefined;

  /**
   * Property names to omit recursively from generated entries.
   *
   * @default [ ]
   */
  skipPropsWithName: string[];

  /**
   * Whether to recursively omit properties that do not have JSDoc descriptions or tags.
   *
   * @default false
   */
  skipPropsWithoutDoc: boolean;

  /**
   * Whether to recursively omit properties declared in installed packages (`node_modules`).
   *
   * @default false
   */
  skipPropsFromExternalFiles: boolean;
};

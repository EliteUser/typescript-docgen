export type DocgenPresetName = "typescript" | "react" | "dom";

export const DEFAULT_PRESETS: readonly DocgenPresetName[] = ["typescript", "react", "dom"];

/**
 * The file a declaration lives in, as far as presets are concerned.
 */
export type PresetDeclarationFile = {
  path: string;
  isDefaultLibrary: boolean;
};

const REACT_PACKAGE = /\/node_modules\/(?:@types\/)?react\//;

/**
 * Presets go by where a declaration lives rather than by its name: `typescript` covers the
 * TypeScript library files, `dom` the DOM ones among them, and `react` the `react` and
 * `@types/react` packages, HTML attribute interfaces included.
 */
const getPresetOfFile = ({
  path,
  isDefaultLibrary,
}: PresetDeclarationFile): DocgenPresetName | undefined => {
  if (isDefaultLibrary) {
    return path.split("/").at(-1)?.startsWith("lib.dom") ? "dom" : "typescript";
  }
  return REACT_PACKAGE.test(path) ? "react" : undefined;
};

export const isPresetDeclarationFile = (
  presets: readonly DocgenPresetName[],
  file: PresetDeclarationFile,
): boolean => {
  const preset = getPresetOfFile(file);
  return preset !== undefined && presets.includes(preset);
};

/**
 * With the React preset, a `React.`-qualified name that has no documented target shows unqualified.
 */
export const resolvePresetDisplayAlias = (
  presets: readonly DocgenPresetName[],
  typeName: string,
): string =>
  presets.includes("react") && typeName.startsWith("React.")
    ? typeName.slice("React.".length)
    : typeName;

export const isDocgenPresetName = (value: string): value is DocgenPresetName => {
  return value === "typescript" || value === "react" || value === "dom";
};

import type { DocgenPresetName, PresetDeclarationFile } from "./config-presets.types";

import { CONFIG_PRESETS } from "./config-presets.constants";

/**
 * Presets go by where a declaration lives rather than by its name: `typescript` covers the
 * TypeScript library files, `dom` the DOM ones among them, and `react` the `react` and
 * `@types/react` packages, HTML attribute interfaces included.
 */
const getPresetOfFile = (file: PresetDeclarationFile): DocgenPresetName | undefined => {
  const { path, isDefaultLibrary } = file;

  if (isDefaultLibrary) {
    const isDomLibrary = path.split("/").at(-1)?.startsWith(CONFIG_PRESETS.DOM_LIBRARY_PREFIX);

    return isDomLibrary ? "dom" : "typescript";
  }

  return CONFIG_PRESETS.REACT_PACKAGE.test(path) ? "react" : undefined;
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
): string => {
  if (presets.includes("react") && typeName.startsWith(CONFIG_PRESETS.REACT_NAMESPACE)) {
    return typeName.slice(CONFIG_PRESETS.REACT_NAMESPACE.length);
  }

  return typeName;
};

export const isDocgenPresetName = (value: string): value is DocgenPresetName => {
  return value === "typescript" || value === "react" || value === "dom";
};

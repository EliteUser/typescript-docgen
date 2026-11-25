export type DocgenPresetName = "typescript" | "react" | "dom";

/**
 * The file a declaration lives in, as far as presets are concerned.
 */
export type PresetDeclarationFile = {
  path: string;
  isDefaultLibrary: boolean;
};

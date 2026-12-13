import type { DocgenPresetName } from "./config-presets.types";

export const DEFAULT_PRESETS: readonly DocgenPresetName[] = ["typescript", "react", "dom"];

export const CONFIG_PRESETS = {
  REACT_PACKAGE: /\/node_modules\/(?:@types\/)?react\//,
  DOM_LIBRARY_PREFIX: "lib.dom",
  REACT_NAMESPACE: "React.",
} as const;

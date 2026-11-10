import type { DocgenConfig } from "../public/config";
import type { PresetDeclarationFile } from "../public/presets";

import { isPresetDeclarationFile } from "../public/presets";

/**
 * User `ignoreTypes` match by qualified or short name, whether or not the type resolves. Presets
 * match by the file of the declaration, so an unresolved type or a project type never matches one.
 */
export const isIgnoredTypeName = (options: {
  config: Pick<DocgenConfig, "ignoreTypes" | "presets">;
  name: string;
  file: PresetDeclarationFile | undefined;
}): boolean => {
  const { config, name, file } = options;
  const shortName = name.split(".").at(-1) ?? name;

  if (config.ignoreTypes.includes(name) || config.ignoreTypes.includes(shortName)) {
    return true;
  }

  return file !== undefined && isPresetDeclarationFile(config.presets, file);
};

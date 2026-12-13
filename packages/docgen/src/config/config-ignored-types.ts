import type { PresetDeclarationFile } from "./config-presets.types";
import type { DocgenConfig } from "./config.types";

import { isPresetDeclarationFile } from "./config-presets";

type IsIgnoredTypeNameOptions = {
  config: Pick<DocgenConfig, "ignoreTypes" | "presets">;
  name: string;
  file: PresetDeclarationFile | undefined;
};

/**
 * User `ignoreTypes` match by qualified or short name, whether or not the type resolves. Presets
 * match by the file of the declaration, so an unresolved type or a project type never matches one.
 */
export const isIgnoredTypeName = (options: IsIgnoredTypeNameOptions): boolean => {
  const { config, name, file } = options;

  const shortName = name.split(".").at(-1) ?? name;

  if (config.ignoreTypes.includes(name) || config.ignoreTypes.includes(shortName)) {
    return true;
  }

  return file !== undefined && isPresetDeclarationFile(config.presets, file);
};

import type { DocgenConfig } from "../public/config";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { isPresetIgnoredTypeName } from "../public/presets";

/**
 * User `ignoreTypes` match by qualified or short name. Preset names only apply to declarations that
 * do not resolve or resolve outside the project, so project types that share a preset name stay
 * documented.
 */
export const isIgnoredTypeName = (options: {
  config: Pick<DocgenConfig, "ignoreTypes" | "presets">;
  name: string;
  /**
   * Only consulted for preset names, so callers may resolve lazily.
   */
  isProjectType: () => boolean;
}): boolean => {
  const { config, name } = options;
  const shortName = name.split(".").at(-1) ?? name;

  if (config.ignoreTypes.includes(name) || config.ignoreTypes.includes(shortName)) {
    return true;
  }

  return isPresetIgnoredTypeName(config.presets, name) && !options.isProjectType();
};

/**
 * Applies {@link isIgnoredTypeName} to a name authored in `parsed`.
 */
export const isIgnoredSourceTypeName = (options: {
  config: Pick<DocgenConfig, "ignoreTypes" | "presets">;
  name: string;
  resolver: TypeResolver;
  filePath: string;
  parsed: ParsedSource;
}): boolean => {
  const { config, name, resolver, filePath, parsed } = options;
  return isIgnoredTypeName({
    config,
    name,
    isProjectType: () =>
      resolver.resolveProjectType({ typeName: name, fromFile: filePath, fromParsed: parsed }) !==
      undefined,
  });
};

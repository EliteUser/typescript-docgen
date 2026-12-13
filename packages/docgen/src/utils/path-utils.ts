export const normalizePath = (path: string): string => {
  return path.split("\\").join("/");
};

/**
 * Whether a path belongs to an installed package rather than the documented project.
 */
export const isExternalPath = (path: string): boolean => {
  return normalizePath(path).includes("/node_modules/");
};

/**
 * What TypeScript reads as source; a dev server reports changes to every other file as well.
 */
export const isScriptFile = (path: string): boolean => {
  return /\.[cm]?[jt]sx?$/.test(path);
};

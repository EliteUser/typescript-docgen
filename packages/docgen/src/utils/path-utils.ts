export const normalizePath = (path: string): string => {
  return path.split("\\").join("/");
};
/**
 * Whether a path belongs to an installed package rather than the documented project.
 */
export const isExternalPath = (path: string): boolean => {
  return normalizePath(path).includes("/node_modules/");
};

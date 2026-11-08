import picomatch from "picomatch";

export const normalizePath = (path: string): string => {
  return path.split("\\").join("/");
};
/**
 * Whether a path belongs to an installed package rather than the documented project.
 */
export const isExternalPath = (path: string): boolean => {
  return normalizePath(path).includes("/node_modules/");
};
export const uniqueFiles = (files: Array<string | undefined>): string[] => {
  return [...new Set(files.filter((file): file is string => Boolean(file)).map(normalizePath))];
};
export const matchesGlob = (path: string, pattern: string): boolean => {
  return globMatcher(normalizePath(pattern))(normalizePath(path));
};
const globCache = new Map<string, picomatch.Matcher>();
const globMatcher = (pattern: string): picomatch.Matcher => {
  const normalized = normalizePath(pattern);
  const cached = globCache.get(normalized);
  if (cached) {
    return cached;
  }
  const matcher = picomatch(normalized, { dot: true });
  globCache.set(normalized, matcher);
  return matcher;
};

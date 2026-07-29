import picomatch from "picomatch";

export const normalizePath = (path: string): string => {
  return path.split("\\").join("/");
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

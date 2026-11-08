import fastGlob from "fast-glob";
import { statSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

import type { DocgenConfig } from "../public/config";

import { errorMessage } from "../utils/errors";
import { matchesGlob, normalizePath } from "../utils/path-utils";

const FALLBACK_INCLUDE_PATTERNS = ["**/*.ts", "**/*.tsx"];
const INTERNAL_EXCLUDE_PATTERNS = ["**/.git/**", "**/node_modules/**"];

export const scanProjectFiles = (rootDir: string, config: DocgenConfig): string[] => {
  const absoluteRoot = resolve(rootDir);

  try {
    if (!statSync(absoluteRoot).isDirectory()) {
      throw new Error("Project root is not a directory.");
    }

    const patterns = config.include.length > 0 ? config.include : FALLBACK_INCLUDE_PATTERNS;
    const files = fastGlob.sync(patterns, {
      absolute: true,
      cwd: absoluteRoot,
      dot: true,
      followSymbolicLinks: false,
      ignore: [...config.exclude, ...INTERNAL_EXCLUDE_PATTERNS],
      onlyFiles: true,
      suppressErrors: false,
      unique: true,
    });

    return files.map(normalizePath).filter(isTypeScriptSourceFile).sort(comparePaths);
  } catch (error) {
    const message = errorMessage(error);
    throw new Error(
      `Failed to scan project files under "${normalizePath(absoluteRoot)}": ${message}`,
      {
        cause: error,
      },
    );
  }
};

/**
 * Applies configured include/exclude globs to a path relative to the scan root. An empty include
 * list matches every path.
 */
export const matchesProjectGlobs = (relativePath: string, config: DocgenConfig): boolean => {
  const normalized = normalizePath(relativePath);
  return (
    (config.include.length === 0 ||
      config.include.some((pattern) => matchesGlob(normalized, pattern))) &&
    !config.exclude.some((pattern) => matchesGlob(normalized, pattern))
  );
};

/**
 * Whether a file under `rootDir` belongs to the project scan, using the same rules as
 * {@link scanProjectFiles}.
 */
export const isProjectSourceFile = (
  filePath: string,
  rootDir: string,
  config: DocgenConfig,
): boolean => {
  const relativePath = normalizePath(relative(rootDir, filePath));
  return (
    isTypeScriptSourceFile(normalizePath(filePath)) &&
    !relativePath.startsWith("../") &&
    !INTERNAL_EXCLUDE_PATTERNS.some((pattern) => matchesGlob(relativePath, pattern)) &&
    matchesProjectGlobs(relativePath, config)
  );
};

const isTypeScriptSourceFile = (filePath: string): boolean => {
  if (filePath.endsWith(".d.ts")) {
    return false;
  }
  const extension = extname(filePath);
  return extension === ".ts" || extension === ".tsx";
};

const comparePaths = (left: string, right: string): number => {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
};

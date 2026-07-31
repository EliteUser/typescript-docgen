import fastGlob from "fast-glob";
import { statSync } from "node:fs";
import { extname, resolve } from "node:path";

import type { DocgenConfig } from "../public/config";

import { errorMessage } from "../utils/errors";
import { normalizePath } from "../utils/path-utils";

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

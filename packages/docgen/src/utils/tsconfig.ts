import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { isRecord } from "./is-record";
import { normalizePath } from "./path-utils";

export const isFile = (filePath: string): boolean => {
  return existsSync(filePath) && statSync(filePath).isFile();
};

/**
 * The first of `fileNames` found in `startDir` or the nearest directory above it.
 */
export const findNearestFile = (
  startDir: string,
  fileNames: readonly string[],
): string | undefined => {
  let current = normalizePath(resolve(startDir));

  while (true) {
    const candidate = fileNames
      .map((fileName) => normalizePath(resolve(current, fileName)))
      .find(isFile);

    if (candidate) {
      return candidate;
    }

    const parent = normalizePath(dirname(current));

    if (parent === current) {
      return undefined;
    }

    current = parent;
  }
};

/**
 * Describes the first part of a tsconfig that cannot be used as written, if any.
 */
export const findUnsupportedTsconfigShape = (value: unknown): string | undefined => {
  if (!isRecord(value)) {
    return "root must be a JSON object";
  }

  const { compilerOptions } = value;

  if (compilerOptions === undefined) {
    return undefined;
  }

  if (!isRecord(compilerOptions)) {
    return "compilerOptions must be an object";
  }

  if (compilerOptions.baseUrl !== undefined && typeof compilerOptions.baseUrl !== "string") {
    return "compilerOptions.baseUrl must be a string";
  }

  const { paths } = compilerOptions;

  if (paths === undefined) {
    return undefined;
  }

  if (!isRecord(paths)) {
    return "compilerOptions.paths must be an object";
  }

  for (const [alias, targets] of Object.entries(paths)) {
    const valid =
      typeof targets === "string" ||
      (Array.isArray(targets) && targets.every((target) => typeof target === "string"));

    if (!valid) {
      return `compilerOptions.paths["${alias}"] must be a string or string array`;
    }
  }

  return undefined;
};

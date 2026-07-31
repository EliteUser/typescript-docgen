import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { normalizePath } from "./path-utils";

export const findNearestTsconfig = (startDir: string): string | undefined => {
  let current = normalizePath(resolve(startDir));
  while (true) {
    const candidate = normalizePath(resolve(current, "tsconfig.json"));
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
    const parent = normalizePath(dirname(current));
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
};

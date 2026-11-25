import { createRequire } from "node:module";
import { vi } from "vitest";

import type * as Core from "../../src";

const require = createRequire(import.meta.url);
const TYPESCRIPT_MODULE = /[\\/]node_modules[\\/]typescript[\\/]/;
const TYPESCRIPT_ENTRY = /[\\/]node_modules[\\/]typescript[\\/]lib[\\/]typescript\.js$/;

/**
 * Whether the TypeScript compiler is in Node's module cache, which every `createRequire` shares.
 */
export const isTypeScriptLoaded = (): boolean => {
  return Object.keys(require.cache).some((key) => TYPESCRIPT_ENTRY.test(key));
};

/**
 * Evicts TypeScript from the module cache and resets Vitest's module registry, so that
 * {@link isTypeScriptLoaded} reports only what modules imported afterwards load.
 */
export const forgetTypeScript = (): void => {
  for (const key of Object.keys(require.cache)) {
    if (TYPESCRIPT_MODULE.test(key)) {
      delete require.cache[key];
    }
  }

  vi.resetModules();
};

/**
 * Imports a fresh copy of the core package after {@link forgetTypeScript}.
 */
export const importCoreWithoutTypeScript = async (): Promise<typeof Core> => {
  forgetTypeScript();

  return import("../../src/index");
};

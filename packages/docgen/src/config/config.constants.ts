import type { DocgenConfig } from "./config.types";

import { DEFAULT_PRESETS } from "./config-presets.constants";

export const DEFAULT_CONFIG: DocgenConfig = {
  presets: [...DEFAULT_PRESETS],
  ignoreTypes: [],
  maxDepth: 3,
  externalTypes: "reference",
  tsconfig: undefined,
  tags: {},
  propFilter: undefined,
  skipPropsWithName: [],
  skipPropsWithoutDoc: false,
  skipPropsFromExternalFiles: false,
};

/**
 * FNV-1a parameters of the configuration hash.
 */
export const CONFIG = {
  HASH_OFFSET_BASIS: 2166136261,
  HASH_PRIME: 16777619,
} as const;

export const ErrorMessages = {
  INVALID_PRESETS: "Invalid docgen config presets. Expected an array of strings.",
  INVALID_PRESET: (preset: string) => {
    return `Invalid docgen config preset "${preset}". Expected one of: typescript, react, dom.`;
  },
  INVALID_MAX_DEPTH: (maxDepth: unknown) => {
    return `Invalid docgen config maxDepth "${String(maxDepth)}". Expected a non-negative integer.`;
  },
  INVALID_EXTERNAL_TYPES: (externalTypes: unknown) => {
    return `Invalid docgen config externalTypes "${String(externalTypes)}". Expected "ignore", "reference", or "resolve".`;
  },
  INVALID_STRING_ARRAY: (name: string) => {
    return `Invalid docgen config ${name}. Expected an array of strings.`;
  },
  INVALID_STRING: (name: string) => {
    return `Invalid docgen config ${name}. Expected a string.`;
  },
  INVALID_BOOLEAN: (name: string) => {
    return `Invalid docgen config ${name}. Expected a boolean.`;
  },
  INVALID_FUNCTION: (name: string) => {
    return `Invalid docgen config ${name}. Expected a function.`;
  },
  INVALID_TAGS: "Invalid docgen config tags. Expected an object of functions.",
  INVALID_TAG_PARSER: (name: string) => {
    return `Invalid docgen config tags.${name}. Expected a function.`;
  },
} as const;

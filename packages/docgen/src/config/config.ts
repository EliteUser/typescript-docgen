import type { DocgenPresetName } from "./config-presets.types";
import type { DocgenConfig, DocTagParser } from "./config.types";

import { isRecord } from "../utils";
import { isDocgenPresetName } from "./config-presets";
import { DEFAULT_PRESETS } from "./config-presets.constants";
import { CONFIG, DEFAULT_CONFIG, ErrorMessages } from "./config.constants";

type BooleanOptionName = "skipPropsWithoutDoc" | "skipPropsFromExternalFiles";

export const resolveConfig = (partial?: Partial<DocgenConfig>): DocgenConfig => {
  const options = partial ?? {};

  const presets = normalizePresets(options.presets ?? DEFAULT_CONFIG.presets);
  const tags = normalizeTagParsers(options.tags);

  return {
    ...DEFAULT_CONFIG,
    ...options,
    presets,
    ignoreTypes: [...new Set(normalizeStringArrayOption("ignoreTypes", options.ignoreTypes))],
    maxDepth: normalizeMaxDepth(options.maxDepth),
    externalTypes: normalizeExternalTypes(options.externalTypes),
    tsconfig: normalizeOptionalStringOption("tsconfig", options.tsconfig),
    tags,
    propFilter: normalizeOptionalFunctionOption("propFilter", options.propFilter),
    skipPropsWithName:
      normalizeStringArrayOption("skipPropsWithName", options.skipPropsWithName) ?? [],
    skipPropsWithoutDoc: normalizeBooleanOption("skipPropsWithoutDoc", options.skipPropsWithoutDoc),
    skipPropsFromExternalFiles: normalizeBooleanOption(
      "skipPropsFromExternalFiles",
      options.skipPropsFromExternalFiles,
    ),
  };
};

export const createConfigHash = (config: DocgenConfig): string => {
  return hashString(stableSerialize(config));
};

const normalizePresets = (values: unknown): DocgenPresetName[] => {
  if (!Array.isArray(values) || !values.every((value) => typeof value === "string")) {
    throw new Error(ErrorMessages.INVALID_PRESETS);
  }

  const invalid = values.find((value) => !isDocgenPresetName(value));

  if (invalid !== undefined) {
    throw new Error(ErrorMessages.INVALID_PRESET(invalid));
  }

  const selected = new Set(values);

  return DEFAULT_PRESETS.filter((preset) => selected.has(preset));
};

const normalizeMaxDepth = (value: unknown): number => {
  const maxDepth = value ?? DEFAULT_CONFIG.maxDepth;

  if (!Number.isInteger(maxDepth) || typeof maxDepth !== "number" || maxDepth < 0) {
    throw new Error(ErrorMessages.INVALID_MAX_DEPTH(maxDepth));
  }

  return maxDepth;
};

const normalizeExternalTypes = (value: unknown): DocgenConfig["externalTypes"] => {
  const externalTypes = value ?? DEFAULT_CONFIG.externalTypes;

  if (externalTypes !== "ignore" && externalTypes !== "reference" && externalTypes !== "resolve") {
    throw new Error(ErrorMessages.INVALID_EXTERNAL_TYPES(externalTypes));
  }

  return externalTypes;
};

const normalizeStringArrayOption = (name: string, value: unknown): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(ErrorMessages.INVALID_STRING_ARRAY(name));
  }

  return [...value];
};

const normalizeOptionalStringOption = (name: string, value: unknown): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new Error(ErrorMessages.INVALID_STRING(name));
  }

  return value;
};

const normalizeBooleanOption = (name: BooleanOptionName, value: unknown): boolean => {
  if (value === undefined) {
    return DEFAULT_CONFIG[name];
  }

  if (typeof value !== "boolean") {
    throw new Error(ErrorMessages.INVALID_BOOLEAN(name));
  }

  return value;
};

const normalizeOptionalFunctionOption = <TValue>(
  name: string,
  value: TValue | undefined,
): TValue | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "function") {
    throw new Error(ErrorMessages.INVALID_FUNCTION(name));
  }

  return value;
};

/**
 * Tag names are matched in lower case.
 */
const normalizeTagParsers = (value: unknown): Record<string, DocTagParser> => {
  if (value === undefined) {
    return {};
  }

  if (!isRecord(value)) {
    throw new Error(ErrorMessages.INVALID_TAGS);
  }

  const tags: Record<string, DocTagParser> = {};

  for (const [name, parser] of Object.entries(value)) {
    if (typeof parser !== "function") {
      throw new Error(ErrorMessages.INVALID_TAG_PARSER(name));
    }

    tags[name.toLowerCase()] = parser as DocTagParser;
  }

  return tags;
};

/**
 * Text that is equal for equal configurations; functions are compared by their source.
 */
export const stableSerialize = (value: unknown): string => {
  if (value === null) {
    return "null";
  }

  if (value === undefined) {
    return "undefined";
  }

  if (typeof value === "function") {
    return `function:${value.name}:${String(value)}`;
  }

  if (typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const serializedEntries = entries.map(([key, entryValue]) => {
    return `${JSON.stringify(key)}:${stableSerialize(entryValue)}`;
  });

  return `{${serializedEntries.join(",")}}`;
};

const hashString = (input: string): string => {
  let hash: number = CONFIG.HASH_OFFSET_BASIS;

  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, CONFIG.HASH_PRIME);
  }

  return (hash >>> 0).toString(36);
};

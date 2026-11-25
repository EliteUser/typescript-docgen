import type { ImportedTypeStatus } from "./transform.types";

type ImportedTypeUnresolvedOptions = {
  label: string;
  importedName: string;
  importSource: string;
  status: ImportedTypeStatus;
};

type StaticSymbolUnexportedOptions = {
  label: string;
  path: string;
  symbol: string;
};

/**
 * Texts of unresolved `getDocs()` calls: warnings under `vite serve`, part of an error under `vite
 * build`.
 */
export const WarningMessages = {
  GENERIC_LABEL: (typeName: string) => {
    return `getDocs<${typeName}>`;
  },
  STATIC_LABEL: (path: string, symbol: string) => {
    return `getDocs({ path: ${JSON.stringify(path)}, symbol: ${JSON.stringify(symbol)} })`;
  },
  SCHEMA_UNRESOLVED: (label: string, sourceFile: string) => {
    return `${label} could not be resolved from ${sourceFile}`;
  },
  OPTIONS_UNSUPPORTED: (start: number, reason: string | undefined) => {
    return `getDocs options at ${start} ${reason}.`;
  },
  TYPE_ARGUMENT_MISSING: (start: number) => {
    return `getDocs call at ${start} is missing a type argument`;
  },
  TYPE_ARGUMENT_NOT_NAMED: (typeArgText: string, start: number) => {
    return [
      `getDocs<${typeArgText}> at ${start} must use a plain named type reference.`,
      "Name the type first, then call getDocs<Name>().",
    ].join(" ");
  },
  NESTED_TYPE: (label: string, start: number) => {
    return `${label} at ${start} refers to a nested type declaration`;
  },
  IMPORTED_TYPE_UNRESOLVED: (options: ImportedTypeUnresolvedOptions) => {
    const { label, importedName, importSource, status } = options;

    return [
      `${label} imports ${importedName} from ${JSON.stringify(importSource)}, but the target module`,
      status === "moduleUnresolved" ? "could not be resolved" : "does not export that type",
    ].join(" ");
  },
  STATIC_MODULE_UNRESOLVED: (label: string) => {
    return `${label} could not resolve the target module`;
  },
  STATIC_SYMBOL_UNEXPORTED: (options: StaticSymbolUnexportedOptions) => {
    const { label, path, symbol } = options;

    return `${label} resolved ${JSON.stringify(path)}, but ${symbol} is not exported by the target module`;
  },
} as const;

export const ErrorMessages = {
  COMPILE_FAILED: (id: string, messages: string[]) => {
    return [
      `@synthfall/typescript-docgen-vite could not compile all getDocs() calls in ${id}.`,
      ...messages.map((message) => `- ${message}`),
    ].join("\n");
  },
} as const;

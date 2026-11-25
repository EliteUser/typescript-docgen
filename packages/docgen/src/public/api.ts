import { resolve } from "node:path";

import type { DocgenConfig } from "../config";
import type { DocSchema } from "../schema";
import type { DocGenerationResult, GenerateDocsFromSourceOptions, GetDocs } from "./api.types";

import { resolveConfig } from "../config";
import { TypeResolver } from "../resolver";
import { buildDocSchema } from "../schema";
import { normalizePath } from "../utils";
import { API, ErrorMessages } from "./api.constants";

type GenerateDocsOptions = {
  /**
   * Source file path that contains the requested type.
   */
  filePath: string;

  /**
   * Type name to generate schema for.
   */
  typeName: string;

  /**
   * Docgen config overrides for this generation.
   */
  config?: Partial<DocgenConfig>;
};

type GenerateDocsResultOptions = GenerateDocsOptions & {
  /**
   * Source text used instead of reading `filePath`.
   */
  sourceText?: string;
};

export const getDocs: GetDocs = () => {
  throw new Error(ErrorMessages.GET_DOCS_NOT_COMPILED);
};

export const generateDocsFromSource = (options: GenerateDocsFromSourceOptions): DocSchema => {
  return generateDocsResultFromSource(options).schema;
};

export const generateDocs = (options: GenerateDocsOptions): DocSchema => {
  const { filePath } = options;

  return generateDocsResult({
    ...options,
    filePath: resolve(filePath),
  }).schema;
};

export const generateDocsResultFromSource = (
  options: GenerateDocsFromSourceOptions,
): DocGenerationResult => {
  const { source, typeName, fileName = API.ANONYMOUS_FILE_NAME, config } = options;

  return generateDocsResult({
    filePath: fileName,
    typeName,
    config,
    sourceText: source,
  });
};

/**
 * One generation in a TypeScript project of its own. A single generation has nothing to recover: a
 * source it cannot use is an error, not an outcome.
 */
export const generateDocsResult = (options: GenerateDocsResultOptions): DocGenerationResult => {
  const { filePath, typeName, sourceText } = options;

  const config = resolveConfig(options.config);
  const resolver = new TypeResolver(config);

  try {
    const { schema, dependencies, diagnostics } = buildDocSchema({
      filePath,
      typeName,
      config,
      resolver,
      sourceText,
    });
    const failure = diagnostics.find(({ code, filePath: failedFile }) => {
      return code.startsWith("source-") && failedFile === normalizePath(filePath);
    });

    if (failure) {
      throw new Error(
        failure.code === "source-parse-failed"
          ? ErrorMessages.PARSE_ERRORS(filePath, failure.cause)
          : `${failure.message} ${failure.cause}`,
      );
    }

    return {
      schema,
      dependencies,
      diagnostics,
    };
  } finally {
    resolver.dispose();
  }
};

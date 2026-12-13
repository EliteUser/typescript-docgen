import type { DocgenConfig } from "../config";
import type { TypeResolver } from "../resolver";
import type { ResolverDiagnostic } from "../utils";
import type { DocSchema } from "./doc-schema.types";

import { buildSemanticDocSchema } from "../semantic";
import { dedupeDiagnostics, normalizePath } from "../utils";

type DocSchemaBuildResult = {
  /**
   * Generated documentation schema.
   */
  schema: DocSchema;

  /**
   * Files a change in which can change this result, including missing ones it looked for and the
   * TypeScript configuration.
   */
  dependencies: string[];

  /**
   * Setup diagnostics plus diagnostics produced by the files this build used.
   */
  diagnostics: ResolverDiagnostic[];
};

type BuildDocSchemaOptions = {
  typeName: string;
  filePath: string;
  config: DocgenConfig;
  resolver: TypeResolver;
  sourceText?: string;
};

export const buildDocSchema = (options: BuildDocSchemaOptions): DocSchemaBuildResult => {
  const { filePath, resolver } = options;

  const { schema, diagnostics, files } = buildSemanticDocSchema(options);

  return {
    schema,
    dependencies: [
      ...new Set(
        [filePath, ...files, ...resolver.getProjectConfigDependencies(filePath)].map(normalizePath),
      ),
    ],
    diagnostics: dedupeDiagnostics([...resolver.getFileSetupDiagnostics(filePath), ...diagnostics]),
  };
};

import type { DocgenConfig } from "../public/config";
import type { TypeResolver } from "../resolver/resolver";
import type { ResolverDiagnostic } from "../utils/diagnostics";
import type { DocSchema } from "./doc-schema";

import { buildSemanticDocSchema } from "../semantic/semantic-property-resolver";
import { dedupeDiagnostics } from "../utils/diagnostics";
import { normalizePath } from "../utils/path-utils";

export type DocSchemaBuildResult = {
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

export const buildDocSchema = (options: {
  typeName: string;
  filePath: string;
  config: DocgenConfig;
  resolver: TypeResolver;
  sourceText?: string;
}): DocSchemaBuildResult => {
  const { filePath, resolver } = options;
  const { schema, diagnostics, files } = buildSemanticDocSchema(options);
  return {
    schema,
    dependencies: [
      ...new Set(
        [filePath, ...files, ...resolver.getProjectConfigDependencies(filePath)].map(normalizePath),
      ),
    ],
    diagnostics: dedupeDiagnostics([...resolver.getSetupDiagnostics(), ...diagnostics]),
  };
};

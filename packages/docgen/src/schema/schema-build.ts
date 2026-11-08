import type { DocSchemaDependencyRecord } from "../graph/dependency-record-types";
import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { ParsedSource } from "../resolver/parser";
import type { ResolutionResult } from "../resolver/resolution-controller";
import type { TypeResolver } from "../resolver/resolver";
import type { DocSchema } from "./doc-schema";

import { SchemaBuildDependencyRecorder } from "../graph/schema-build-dependency-recorder";
import { collectStaticTypeReferenceNames } from "../model/static-type-references";
import { isIgnoredSourceTypeName } from "../resolver/ignored-types";
import { findTypeDeclaration } from "../resolver/parser";
import { attachRelatedToSchema } from "../resolver/related-entry-builder";
import { resolveDocEntry } from "../resolver/resolution-controller";
import { dedupeDiagnostics } from "../utils/diagnostics";

export type DocSchemaBuildResult = {
  /**
   * Generated documentation schema.
   */
  schema: DocSchema;
  fallbackReason: ResolutionResult["fallbackReason"];
  /**
   * Schema dependency records collected at generation time.
   */
  dependencyRecords: DocSchemaDependencyRecord[];
  /**
   * Setup diagnostics plus diagnostics produced by the files this build used.
   */
  diagnostics: ResolverDiagnostic[];
};

export const buildDocSchema = (options: {
  parsed: ParsedSource;
  typeName: string;
  filePath: string;
  config: DocgenConfig;
  resolver: TypeResolver;
  sourceText?: string;
}): DocSchemaBuildResult => {
  const { parsed, typeName, filePath, config, resolver, sourceText } = options;
  const dependencyRecorder = new SchemaBuildDependencyRecorder();
  dependencyRecorder.recordSchemaOwner(filePath);
  const scoped = resolver.collect(() => {
    const resolution = resolveDocEntry({
      config,
      resolver,
      request: { parsed, typeName, filePath, sourceText },
    });
    recordStaticReferenceDependencies({
      recorder: dependencyRecorder,
      parsed,
      resolver,
      config,
      ownerFile: filePath,
      entryName: resolution.entry?.name,
    });
    const schema: DocSchema = resolution.entry
      ? attachRelatedToSchema({
          entry: resolution.entry,
          filePath,
          parsed,
          sourceText,
          resolver,
          config,
          dependencyRecorder,
        })
      : { version: 1, entries: [], related: [] };
    return { resolution, schema };
  });
  const { resolution, schema } = scoped.value;
  dependencyRecorder.recordResolverTraces(scoped.files);
  dependencyRecorder.recordProjectConfigs(resolver.getProjectConfigDependencies(filePath));

  return {
    schema,
    fallbackReason: resolution.fallbackReason,
    dependencyRecords: dependencyRecorder.finish(),
    diagnostics: dedupeDiagnostics([
      ...resolver.getSetupDiagnostics(),
      ...scoped.diagnostics,
      ...resolution.diagnostics,
    ]),
  };
};

const recordStaticReferenceDependencies = (options: {
  recorder: SchemaBuildDependencyRecorder;
  parsed: ParsedSource;
  resolver: TypeResolver;
  config: DocgenConfig;
  ownerFile: string;
  entryName: string | undefined;
}): void => {
  const { recorder, parsed, resolver, config, ownerFile, entryName } = options;
  if (!entryName) {
    return;
  }
  const found = findTypeDeclaration(parsed, entryName);
  if (!found) {
    return;
  }

  for (const referencedName of collectStaticTypeReferenceNames(found.decl)) {
    if (
      isIgnoredSourceTypeName({
        config,
        name: referencedName,
        resolver,
        filePath: ownerFile,
        parsed,
      })
    ) {
      continue;
    }
    const resolved = resolver.resolveTypeReference({
      typeName: referencedName,
      fromFile: ownerFile,
      fromParsed: parsed,
    });
    if (!resolved) {
      continue;
    }
    recorder.recordResolvedType({
      resolved,
      ownerFile,
      entryName,
      referencedName,
      staticReference: true,
    });
  }
};

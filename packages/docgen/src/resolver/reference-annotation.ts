import type { SchemaBuildDependencyRecorder } from "../graph/schema-build-dependency-recorder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry, DocProperty, DocType, DocTypeReferenceTarget } from "../schema/doc-schema";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { mapDocTypeChildren } from "../model/doc-type-traversal";
import { resolvePresetDisplayAlias } from "../public/presets";
import { normalizePath, uniqueFiles } from "../utils/path-utils";
import { isIgnoredTypeName } from "./ignored-types";

/**
 * Per-schema state shared by related-entry discovery and reference annotation.
 */
export type ReferenceAnnotationContext = {
  rootFile: string;
  rootParsed: ParsedSource;
  /**
   * In-memory source text for semantic fallback against the root file.
   */
  rootSourceText: string | undefined;
  resolver: TypeResolver;
  config: DocgenConfig;
  dependencyRecorder: SchemaBuildDependencyRecorder;
  parsedCache: Map<string, ParsedSource | undefined>;
};

type ReferenceDocType = Extract<DocType, { kind: "reference" }>;

export const getParsedForFile = (
  filePath: string,
  context: ReferenceAnnotationContext,
): ParsedSource | undefined => {
  const normalized = normalizePath(filePath);
  if (normalized === context.rootFile) {
    return context.rootParsed;
  }
  if (!context.parsedCache.has(normalized)) {
    context.parsedCache.set(normalized, context.resolver.parseFileCached(normalized));
  }
  return context.parsedCache.get(normalized);
};

/**
 * Returns the first defined `resolve` result across the parsable `sourceFiles`, in order.
 */
export const findInSourceFiles = <T>(
  sourceFiles: string[],
  context: ReferenceAnnotationContext,
  resolve: (fromFile: string, fromParsed: ParsedSource) => T | undefined,
): T | undefined => {
  for (const filePath of uniqueFiles(sourceFiles)) {
    const parsed = getParsedForFile(filePath, context);
    const result = parsed && resolve(filePath, parsed);
    if (result !== undefined) {
      return result;
    }
  }
  return undefined;
};

/**
 * Applies {@link isIgnoredTypeName} to a reference authored in any of `sourceFiles`.
 */
export const isIgnoredReferenceName = (
  name: string,
  sourceFiles: string[],
  context: ReferenceAnnotationContext,
): boolean =>
  isIgnoredTypeName({
    config: context.config,
    name,
    isProjectType: () =>
      findInSourceFiles(sourceFiles, context, (fromFile, fromParsed) =>
        context.resolver.resolveProjectType({ typeName: name, fromFile, fromParsed }),
      ) !== undefined,
  });

/**
 * Records the declaration a reference resolves to; only expandable declarations become targets.
 */
const resolveReferenceTarget = (
  typeName: string,
  sourceFiles: string[],
  context: ReferenceAnnotationContext,
  entryName: string,
): DocTypeReferenceTarget | undefined =>
  findInSourceFiles(sourceFiles, context, (fromFile, fromParsed) => {
    const request = { typeName, fromFile, fromParsed };
    const resolved = context.resolver.resolveType(request);
    const recorded = resolved ?? context.resolver.resolveTypeReference(request);
    if (!recorded) {
      return undefined;
    }
    context.dependencyRecorder.recordResolvedType({
      resolved: recorded,
      ownerFile: context.rootFile,
      entryName,
      referencedName: typeName,
    });
    return {
      target: resolved && {
        name: resolved.decl.id.name,
        filePath: normalizePath(resolved.filePath),
      },
    };
  })?.target;

export const annotateEntryReferences = (
  entry: DocEntry,
  context: ReferenceAnnotationContext,
): DocEntry => {
  const entryFile = normalizePath(entry.source.filePath || context.rootFile);

  const annotateProperty = (property: DocProperty, ownerFile: string): DocProperty => ({
    ...property,
    type: annotateType(
      property.type,
      uniqueFiles([normalizePath(property.source.filePath || ownerFile), ownerFile]),
    ),
  });

  const annotateType = (type: DocType, sourceFiles: string[]): DocType => {
    if (type.kind === "object") {
      const ownerFile = sourceFiles[0] ?? context.rootFile;
      return {
        ...type,
        properties: type.properties.map((property) => annotateProperty(property, ownerFile)),
      };
    }
    const annotated = mapDocTypeChildren(type, (child) => annotateType(child, sourceFiles));
    return annotated.kind === "reference" ? annotateReference(annotated, sourceFiles) : annotated;
  };

  const annotateReference = (type: ReferenceDocType, sourceFiles: string[]): ReferenceDocType => {
    const target = isIgnoredReferenceName(type.name, sourceFiles, context)
      ? undefined
      : resolveReferenceTarget(type.name, sourceFiles, context, entry.name);
    return target
      ? { ...type, target }
      : { ...type, name: resolvePresetDisplayAlias(context.config.presets, type.name) };
  };

  return {
    ...entry,
    typeParameters: entry.typeParameters.map((param) => ({
      ...param,
      constraint: param.constraint ? annotateType(param.constraint, [entryFile]) : undefined,
      default: param.default ? annotateType(param.default, [entryFile]) : undefined,
    })),
    properties: entry.properties.map((property) => annotateProperty(property, entryFile)),
    type: annotateType(entry.type, [entryFile]),
  };
};

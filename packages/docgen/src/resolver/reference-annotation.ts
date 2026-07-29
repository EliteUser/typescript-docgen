import type { SchemaBuildDependencyRecorder } from "../graph/schema-build-dependency-recorder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry, DocProperty, DocType, DocTypeReferenceTarget } from "../schema/doc-schema";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { mapDocTypeChildren } from "../model/doc-type-traversal";
import { normalizePath } from "../utils/path-utils";
import { isIgnoredTypeName } from "./ignored-types";

export type ReferenceAnnotationContext = {
  rootFile: string;
  resolver: TypeResolver;
  ignoreTypes: readonly string[];
  parsedOverride?: ParsedSource;
  /**
   * In-memory source text for semantic fallback against the root file.
   */
  sourceTextOverride?: string;
  parsedCache: Map<string, ParsedSource | undefined>;
  dependencyRecorder?: SchemaBuildDependencyRecorder;
};

type ReferenceDocType = Extract<
  DocType,
  {
    kind: "reference";
  }
>;

export type CreateReferenceAnnotationContextOptions = {
  rootFile: string;
  resolver: TypeResolver;
  config: DocgenConfig;
  parsedOverride: ParsedSource | undefined;
  dependencyRecorder?: SchemaBuildDependencyRecorder;
  /**
   * In-memory source text for semantic fallback against the root file.
   */
  sourceTextOverride?: string;
};

export const createReferenceAnnotationContext = (
  options: CreateReferenceAnnotationContextOptions,
): ReferenceAnnotationContext => {
  const { rootFile, resolver, config, parsedOverride, sourceTextOverride, dependencyRecorder } =
    options;

  return {
    rootFile: normalizePath(rootFile),
    resolver,
    ignoreTypes: config.ignoreTypes,
    parsedOverride,
    sourceTextOverride,
    parsedCache: new Map(),
    dependencyRecorder,
  };
};

export const annotateEntryReferences = (
  entry: DocEntry,
  context: ReferenceAnnotationContext,
  recordResolverTraces = false,
): DocEntry => {
  const ownerFile = normalizePath(entry.source.filePath || context.rootFile);

  return {
    ...entry,
    typeParameters: entry.typeParameters.map((param) => ({
      ...param,
      constraint: param.constraint
        ? annotateDocTypeReferences({
            type: param.constraint,
            sourceFiles: [ownerFile],
            context,
            entryName: entry.name,
            recordResolverTraces,
          })
        : undefined,
      default: param.default
        ? annotateDocTypeReferences({
            type: param.default,
            sourceFiles: [ownerFile],
            context,
            entryName: entry.name,
            recordResolverTraces,
          })
        : undefined,
    })),
    properties: entry.properties.map((property) =>
      annotatePropertyReferences({
        property,
        ownerFile,
        context,
        entryName: entry.name,
        recordResolverTraces,
      }),
    ),
    type: annotateDocTypeReferences({
      type: entry.type,
      sourceFiles: [ownerFile],
      context,
      entryName: entry.name,
      recordResolverTraces,
    }),
  };
};

type AnnotatePropertyReferencesOptions = {
  property: DocProperty;
  ownerFile: string;
  context: ReferenceAnnotationContext;
  entryName: string;
  recordResolverTraces: boolean;
};

const annotatePropertyReferences = (options: AnnotatePropertyReferencesOptions): DocProperty => {
  const { property, ownerFile, context, entryName, recordResolverTraces } = options;
  const sourceFile = normalizePath(property.source.filePath || ownerFile);

  return {
    ...property,
    type: annotateDocTypeReferences({
      type: property.type,
      sourceFiles: uniqueFiles([sourceFile, ownerFile]),
      context,
      entryName,
      recordResolverTraces,
    }),
  };
};

type AnnotateDocTypeReferencesOptions = {
  type: DocType;
  sourceFiles: string[];
  context: ReferenceAnnotationContext;
  entryName: string;
  recordResolverTraces: boolean;
};

const annotateDocTypeReferences = (options: AnnotateDocTypeReferencesOptions): DocType => {
  const { type, sourceFiles, context, entryName, recordResolverTraces } = options;

  if (type.kind === "object") {
    return {
      ...type,
      properties: type.properties.map((property) =>
        annotatePropertyReferences({
          property,
          ownerFile: sourceFiles[0] ?? context.rootFile,
          context,
          entryName,
          recordResolverTraces,
        }),
      ),
    };
  }

  const annotatedChildren = mapDocTypeChildren(type, (child) =>
    annotateDocTypeReferences({
      type: child,
      sourceFiles,
      context,
      entryName,
      recordResolverTraces,
    }),
  );

  return annotatedChildren.kind === "reference"
    ? annotateReference({
        type: annotatedChildren,
        sourceFiles,
        context,
        entryName,
        recordResolverTraces,
      })
    : annotatedChildren;
};

type AnnotateReferenceOptions = {
  type: ReferenceDocType;
  sourceFiles: string[];
  context: ReferenceAnnotationContext;
  entryName: string;
  recordResolverTraces: boolean;
};

const annotateReference = (options: AnnotateReferenceOptions): ReferenceDocType => {
  const { type, sourceFiles, context, entryName, recordResolverTraces } = options;
  const target = isIgnoredTypeName({ config: context, name: type.name })
    ? undefined
    : resolveReferenceTarget({
        typeName: type.name,
        sourceFiles,
        context,
        entryName,
        recordResolverTraces,
      });

  return {
    ...type,
    ...(target ? { target } : {}),
  };
};

type ResolveReferenceTargetOptions = {
  typeName: string;
  sourceFiles: string[];
  context: ReferenceAnnotationContext;
  entryName: string;
  recordResolverTraces: boolean;
};

const resolveReferenceTarget = (
  options: ResolveReferenceTargetOptions,
): DocTypeReferenceTarget | undefined => {
  const { typeName, sourceFiles, context, entryName, recordResolverTraces } = options;

  for (const filePath of uniqueFiles(sourceFiles)) {
    const parsed = getParsedForFile(filePath, context);
    if (!parsed) {
      continue;
    }

    const resolved = context.resolver.resolveType({
      typeName,
      fromFile: filePath,
      fromParsed: parsed,
    });
    if (!resolved) {
      if (recordResolverTraces) {
        const referenceResolution = context.resolver.resolveTypeReference({
          typeName,
          fromFile: filePath,
          fromParsed: parsed,
        });
        if (referenceResolution) {
          context.dependencyRecorder?.recordResolvedType({
            resolved: referenceResolution,
            ownerFile: context.rootFile,
            entryName,
            referencedName: typeName,
          });
          return undefined;
        }
      }
      continue;
    }

    if (recordResolverTraces) {
      context.dependencyRecorder?.recordResolvedType({
        resolved,
        ownerFile: context.rootFile,
        entryName,
        referencedName: typeName,
      });
    }

    return {
      name: resolved.decl.id.name,
      filePath: normalizePath(resolved.filePath),
    };
  }

  return undefined;
};

export const getParsedForFile = (
  filePath: string,
  context: ReferenceAnnotationContext,
): ParsedSource | undefined => {
  const normalized = normalizePath(filePath);

  if (normalized === context.rootFile && context.parsedOverride) {
    return context.parsedOverride;
  }

  if (context.parsedCache.has(normalized)) {
    return context.parsedCache.get(normalized);
  }

  const parsed = context.resolver.parseFileCached(normalized);
  context.parsedCache.set(normalized, parsed);

  return parsed;
};

export const getSourceTextForFile = (
  filePath: string,
  context: ReferenceAnnotationContext,
): string | undefined => {
  if (normalizePath(filePath) !== context.rootFile) {
    return undefined;
  }

  return context.sourceTextOverride;
};

export const uniqueFiles = (files: Array<string | undefined>): string[] => {
  return [...new Set(files.filter((file): file is string => Boolean(file)).map(normalizePath))];
};

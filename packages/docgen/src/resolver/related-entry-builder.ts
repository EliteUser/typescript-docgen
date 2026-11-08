import type { SchemaBuildDependencyRecorder } from "../graph/schema-build-dependency-recorder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry, DocSchema } from "../schema/doc-schema";
import type { ParsedSource } from "./parser";
import type { ReferenceAnnotationContext } from "./reference-annotation";
import type { TypeResolver } from "./resolver";

import { normalizePath } from "../utils/path-utils";
import {
  annotateEntryReferences,
  findInSourceFiles,
  isIgnoredReferenceName,
} from "./reference-annotation";
import { resolveDocEntry } from "./resolution-controller";
import { collectReferencedTypeRecords } from "./source-reference-collector";

const typeKey = (filePath: string, typeName: string): string =>
  `${normalizePath(filePath)}:${typeName}`;

const buildRelatedDocEntries = (
  primary: DocEntry,
  context: ReferenceAnnotationContext,
): DocEntry[] => {
  const { rootFile, resolver, config } = context;
  const result: DocEntry[] = [];
  const seenEntries = new Set([typeKey(primary.source.filePath || rootFile, primary.name)]);
  const processedRefs = new Set<string>();
  const queue = collectReferencedTypeRecords({ entry: primary, fallbackFilePath: rootFile });

  for (let index = 0; index < queue.length; index++) {
    const candidate = queue[index];
    const refKey = `${candidate.name}:${candidate.sourceFiles.join("|")}`;
    if (processedRefs.has(refKey)) {
      continue;
    }
    processedRefs.add(refKey);

    if (isIgnoredReferenceName(candidate.name, candidate.sourceFiles, context)) {
      continue;
    }
    const resolved = findInSourceFiles(candidate.sourceFiles, context, (fromFile, fromParsed) =>
      resolver.resolveType({ typeName: candidate.name, fromFile, fromParsed }),
    );
    if (!resolved) {
      continue;
    }
    context.dependencyRecorder.recordResolvedType({
      resolved,
      ownerFile: rootFile,
      entryName: candidate.name,
      referencedName: candidate.name,
    });

    const declName = resolved.decl.id.name;
    const entryKey = typeKey(resolved.filePath, declName);
    if (seenEntries.has(entryKey)) {
      continue;
    }

    const entry = resolveDocEntry({
      request: {
        parsed: resolved.parsed,
        typeName: declName,
        filePath: resolved.filePath,
        sourceText:
          normalizePath(resolved.filePath) === rootFile ? context.rootSourceText : undefined,
      },
      config,
      resolver,
    }).entry;
    if (!entry) {
      continue;
    }

    seenEntries.add(entryKey);
    result.push(entry);
    queue.push(...collectReferencedTypeRecords({ entry, fallbackFilePath: resolved.filePath }));
  }

  return result;
};

/**
 * Builds the related entries of `entry`, annotates every reference with its target, and records the
 * resulting schema dependencies.
 */
export const attachRelatedToSchema = (options: {
  entry: DocEntry;
  filePath: string;
  parsed: ParsedSource;
  /**
   * In-memory source text for the root file when no on-disk file exists.
   */
  sourceText: string | undefined;
  resolver: TypeResolver;
  config: DocgenConfig;
  dependencyRecorder: SchemaBuildDependencyRecorder;
}): DocSchema => {
  const { entry, filePath, parsed, sourceText, resolver, config, dependencyRecorder } = options;
  const context: ReferenceAnnotationContext = {
    rootFile: normalizePath(filePath),
    rootParsed: parsed,
    rootSourceText: sourceText,
    resolver,
    config,
    dependencyRecorder,
    parsedCache: new Map(),
  };
  const related = buildRelatedDocEntries(entry, context);
  const annotatedEntry = annotateEntryReferences(entry, context);
  const annotatedRelated = related.map((relatedEntry) =>
    annotateEntryReferences(relatedEntry, context),
  );

  dependencyRecorder.recordEntry(annotatedEntry, false);
  for (const relatedEntry of annotatedRelated) {
    dependencyRecorder.recordEntry(relatedEntry, true);
  }

  return { version: 1, entries: [annotatedEntry], related: annotatedRelated };
};

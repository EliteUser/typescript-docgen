import type { DocEntry, DocType } from "../schema/doc-schema";

import { visitDocTypeChildren } from "../model/doc-type-traversal";
import { normalizePath, uniqueFiles } from "../utils/path-utils";

export type ReferencedTypeRecord = {
  /**
   * Referenced type name as it appears in the current source context.
   */
  name: string;
  /**
   * Source files to try when resolving this reference, in priority order.
   */
  sourceFiles: string[];
};

/**
 * Collects every reference in `entry` with the files that can resolve it, sorted by name and files.
 */
export const collectReferencedTypeRecords = (options: {
  entry: DocEntry;
  /**
   * File to use when the entry does not carry a source file.
   */
  fallbackFilePath?: string;
}): ReferencedTypeRecord[] => {
  const { entry, fallbackFilePath } = options;
  const records: ReferencedTypeRecord[] = [];
  const seen = new Set<string>();

  const walk = (type: DocType, sourceFiles: string[]): void => {
    if (type.kind === "reference") {
      const key = `${type.name}:${sourceFiles.join("|")}`;
      if (!seen.has(key)) {
        seen.add(key);
        records.push({ name: type.name, sourceFiles });
      }
    }
    if (type.kind === "object") {
      for (const property of type.properties) {
        walk(property.type, uniqueFiles([property.source.filePath, sourceFiles[0]]));
      }
      return;
    }
    visitDocTypeChildren(type, (child) => walk(child, sourceFiles));
  };

  const ownerFile = normalizePath(entry.source.filePath || fallbackFilePath || "");
  const entryFiles = uniqueFiles([ownerFile]);
  walk(entry.type, entryFiles);
  for (const property of entry.properties) {
    walk(property.type, uniqueFiles([property.source.filePath, ownerFile]));
  }
  for (const typeParameter of entry.typeParameters) {
    if (typeParameter.constraint) {
      walk(typeParameter.constraint, entryFiles);
    }
    if (typeParameter.default) {
      walk(typeParameter.default, entryFiles);
    }
  }

  const filesKey = (record: ReferencedTypeRecord) => record.sourceFiles.join("|");
  return records.sort(
    (first, second) =>
      first.name.localeCompare(second.name) || filesKey(first).localeCompare(filesKey(second)),
  );
};

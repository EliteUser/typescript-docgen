import type { ResolvedType } from "../resolver/resolver";
import type { DocEntry, DocType } from "../schema/doc-schema";

import { visitDocTypeChildren } from "../model/doc-type-traversal";
import { normalizePath } from "../utils/path-utils";

/**
 * The files one schema build depends on.
 */
export class SchemaBuildDependencyRecorder {
  private readonly files = new Set<string>();

  add(files: Iterable<string>): void {
    for (const file of files) {
      this.files.add(normalizePath(file));
    }
  }

  recordResolvedType(resolved: ResolvedType): void {
    this.add(resolved.sourceFiles);
  }

  /**
   * The static path learns the files it used from the entry it built.
   */
  recordEntry(entry: DocEntry): void {
    this.add([entry.source.filePath]);
    for (const heritage of entry.heritage ?? []) {
      if (heritage.target) {
        this.add([heritage.target.filePath]);
      }
    }
    for (const property of entry.properties) {
      this.add([property.source.filePath]);
      this.recordDocType(property.type);
    }
    this.recordDocType(entry.type);
    for (const { constraint, default: defaultType } of entry.typeParameters) {
      if (constraint) {
        this.recordDocType(constraint);
      }
      if (defaultType) {
        this.recordDocType(defaultType);
      }
    }
  }

  finish(): string[] {
    return [...this.files];
  }

  private recordDocType(type: DocType): void {
    if (type.kind === "reference" && type.target) {
      this.add([type.target.filePath]);
    }
    if (type.kind === "object") {
      for (const property of type.properties) {
        this.add([property.source.filePath]);
        this.recordDocType(property.type);
      }
      return;
    }
    visitDocTypeChildren(type, (child) => this.recordDocType(child));
  }
}

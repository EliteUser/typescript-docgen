import type { ResolvedType } from "../resolver/resolver";
import type { DocEntry, DocType } from "../schema/doc-schema";
import type { DocSchemaDependencyRecord } from "./dependency-record-types";

import { visitDocTypeChildren } from "../model/doc-type-traversal";
import { normalizePath } from "../utils/path-utils";

/**
 * Build-scoped dependency sink. Schema construction and resolver phases can record facts without
 * owning deduplication or output ordering policy.
 */
export class SchemaBuildDependencyRecorder {
  private readonly records: DocSchemaDependencyRecord[] = [];
  private readonly seen = new Set<string>();

  record(record: DocSchemaDependencyRecord): void {
    const normalized = { ...record, filePath: normalizePath(record.filePath) };
    const key = JSON.stringify(normalized);
    if (this.seen.has(key)) {
      return;
    }

    this.seen.add(key);
    this.records.push(normalized);
  }

  recordSchemaOwner(filePath: string): void {
    this.record({ kind: "schemaOwner", filePath });
  }

  recordEntry(entry: DocEntry, related: boolean): void {
    this.record({
      kind: related ? "relatedEntrySource" : "entrySource",
      filePath: entry.source.filePath,
      entryName: entry.name,
    });

    for (const heritage of entry.heritage ?? []) {
      if (!heritage.target) {
        continue;
      }
      this.record({
        kind: "heritageReference",
        filePath: heritage.target.filePath,
        entryName: entry.name,
        referencedName: heritage.name,
        targetName: heritage.target.name,
        heritageReason: heritage.reason,
      });
    }

    for (const property of entry.properties) {
      this.recordProperty(entry.name, property.name, property.source.filePath, property.type);
    }
    this.recordDocType(entry.type, entry.name);

    for (const typeParameter of entry.typeParameters) {
      if (typeParameter.constraint) {
        this.recordDocType(typeParameter.constraint, entry.name);
      }
      if (typeParameter.default) {
        this.recordDocType(typeParameter.default, entry.name);
      }
    }
  }

  recordResolvedType(options: {
    resolved: ResolvedType;
    ownerFile: string;
    entryName: string;
    referencedName: string;
    staticReference?: boolean;
  }): void {
    const { resolved, ownerFile, entryName, referencedName, staticReference } = options;
    const targetName = resolved.decl.id.name;

    if (staticReference) {
      this.record({
        kind: "staticReference",
        filePath: resolved.filePath,
        entryName,
        referencedName,
        targetName,
      });
    }

    for (const sourceFile of resolved.sourceFiles) {
      if (normalizePath(sourceFile) === normalizePath(ownerFile)) {
        continue;
      }
      this.record({
        kind: "resolverTrace",
        filePath: sourceFile,
        entryName,
        referencedName,
        targetName,
      });
    }
  }

  /**
   * Records every source the resolver attempted during the build, including files that were missing
   * or failed to parse, so their later repair or creation rebuilds the schema.
   */
  recordResolverTraces(filePaths: Iterable<string>): void {
    for (const filePath of filePaths) {
      this.record({ kind: "resolverTrace", filePath });
    }
  }

  recordProjectConfigs(filePaths: Iterable<string>): void {
    for (const filePath of filePaths) {
      this.record({ kind: "projectConfig", filePath });
    }
  }

  finish(): DocSchemaDependencyRecord[] {
    return [...this.records];
  }

  private recordProperty(
    entryName: string,
    propertyName: string,
    filePath: string,
    type: DocType,
  ): void {
    this.record({ kind: "propertySource", filePath, entryName, propertyName });
    this.recordDocType(type, entryName, propertyName);
  }

  private recordDocType(type: DocType, entryName: string, propertyName?: string): void {
    if (type.kind === "reference" && type.target) {
      this.record({
        kind: "referenceTarget",
        filePath: type.target.filePath,
        entryName,
        propertyName,
        referencedName: type.name,
        targetName: type.target.name,
      });
    }

    if (type.kind === "object") {
      for (const property of type.properties) {
        this.recordProperty(entryName, property.name, property.source.filePath, property.type);
      }
      return;
    }

    visitDocTypeChildren(type, (child) => this.recordDocType(child, entryName, propertyName));
  }
}

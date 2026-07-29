export type DocSchemaDependencyRecordKind =
  | "schemaOwner"
  | "entrySource"
  | "relatedEntrySource"
  | "propertySource"
  | "referenceTarget"
  | "heritageReference"
  | "staticReference"
  | "resolverTrace"
  | "projectConfig";

export type DocSchemaDependencyRecord = {
  /**
   * Source file that should invalidate the schema when it changes.
   */
  filePath: string;
  /**
   * Why this file is tracked.
   */
  kind: DocSchemaDependencyRecordKind;
  /**
   * Entry whose schema caused the dependency when available.
   */
  entryName?: string;
  /**
   * Property whose source or type caused the dependency when available.
   */
  propertyName?: string;
  /**
   * Reference name as it appears in the schema when available.
   */
  referencedName?: string;
  /**
   * Resolved reference target name when it differs from the displayed name.
   */
  targetName?: string;
  /**
   * Preserved heritage reason when the dependency came from an unexpanded heritage reference.
   */
  heritageReason?: string;
};

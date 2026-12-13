export type GetDocsJsonValue = string | number | boolean | null;

export type GetDocsStaticTarget = {
  path: string;
  symbol: string;
  metadata: Record<string, GetDocsJsonValue>;
};

export type GetDocsTypeImport = {
  importSource: string;
  importedName: string;
};

export type GetDocsGenericCall = {
  kind: "generic";
  start: number;
  end: number;

  /**
   * Source text of the first type argument.
   */
  typeArgText: string | undefined;

  /**
   * Name of a single plain type reference argument.
   */
  typeName: string | undefined;

  /**
   * Module import that declares `typeName`, when it is imported.
   */
  typeImport: GetDocsTypeImport | undefined;
  hasNestedTypeBinding: boolean;
};

export type StaticTargets =
  | {
      targets: GetDocsStaticTarget[];
      unsupportedReason?: undefined;
    }
  | {
      targets?: undefined;
      unsupportedReason: string;
    };

export type StaticOptions = StaticTargets & {
  /**
   * Whether the call passes a target array and returns an array of target metadata and docs.
   */
  batch: boolean;
};

export type GetDocsStaticCall = StaticOptions & {
  kind: "static";
  start: number;
  end: number;
};

export type GetDocsCall = GetDocsGenericCall | GetDocsStaticCall;

export type GetDocsImportUsage = {
  start: number;
  end: number;
  onlyGetDocs: boolean;
  callStarts: Set<number>;
  hasOtherUses: boolean;
};

export type GetDocsScanResult = {
  calls: GetDocsCall[];
  getDocsImports: GetDocsImportUsage[];
};

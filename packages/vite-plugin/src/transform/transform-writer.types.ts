export type VirtualModuleRequest = {
  sourceFile: string;
  typeName: string;
  configHash: string;
};

export type VirtualSchemaReplacement = {
  importStatement: string;
  replacement: string;
};

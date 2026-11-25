export type VirtualModuleRequest = {
  sourceFile: string;
  typeName: string;
  configHash: string;
};

export type VirtualSchemaReplacement = {
  importStatement: string;
  moduleId: string;
  replacement: string;
};

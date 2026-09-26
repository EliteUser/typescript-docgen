export type VirtualModuleRequest = {
  consumerFile: string;
  sourceFile: string;
  typeName: string;
  localTypeName: string;
  index: number;
  bindingName: string;
};
export type VirtualSchemaReplacement = {
  importStatement: string;
  moduleId: string;
  replacement: string;
};
export const createInlineSchemaReplacement = (schema: unknown): string => {
  const json = JSON.stringify(schema);
  const literal = JSON.stringify(json).replaceAll("<", "\\u003c");
  return `JSON.parse(${literal})`;
};
export const createVirtualSchemaReplacement = (
  request: VirtualModuleRequest,
  createVirtualModuleId?: (request: VirtualModuleRequest) => string,
): VirtualSchemaReplacement => {
  const replacement = request.bindingName;
  const moduleId =
    createVirtualModuleId?.(request) ?? `virtual:oxc-ts-docgen/schema/${request.index}`;
  return {
    importStatement: `import ${replacement} from ${JSON.stringify(moduleId)};`,
    moduleId,
    replacement,
  };
};

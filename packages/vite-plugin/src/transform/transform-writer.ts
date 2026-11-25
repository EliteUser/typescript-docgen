const VIRTUAL_DOC_MODULE_PREFIX = "virtual:typescript-docgen/schema";
const RESOLVED_VIRTUAL_DOC_MODULE_PREFIX = `\0${VIRTUAL_DOC_MODULE_PREFIX}`;
type VirtualModuleRequest = {
  sourceFile: string;
  typeName: string;
  configHash: string;
};
const createVirtualDocModuleId = (options: VirtualModuleRequest): string => {
  const { sourceFile, typeName, configHash } = options;
  const params = new URLSearchParams({
    config: configHash,
    source: sourceFile,
    type: typeName,
  });
  return `${VIRTUAL_DOC_MODULE_PREFIX}?${params.toString()}`;
};
export const isVirtualDocModuleId = (id: string): boolean => {
  return id.startsWith(`${VIRTUAL_DOC_MODULE_PREFIX}?`);
};
export const toResolvedVirtualDocModuleId = (id: string): string => {
  if (id.startsWith("\0")) {
    return id;
  }

  return `\0${id}`;
};
export const parseVirtualDocModuleId = (
  id: string,
):
  | {
      configHash: string;
      sourceFile: string;
      typeName: string;
    }
  | undefined => {
  const publicId = id.startsWith(RESOLVED_VIRTUAL_DOC_MODULE_PREFIX) ? id.slice(1) : id;
  if (!isVirtualDocModuleId(publicId)) {
    return undefined;
  }

  const params = new URLSearchParams(publicId.slice(VIRTUAL_DOC_MODULE_PREFIX.length + 1));
  const configHash = params.get("config");
  const sourceFile = params.get("source");
  const typeName = params.get("type");
  if (!configHash || !sourceFile || !typeName) {
    return undefined;
  }

  return { configHash, sourceFile, typeName };
};
type VirtualSchemaReplacement = {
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
  bindingName: string,
): VirtualSchemaReplacement => {
  const replacement = bindingName;
  const moduleId = createVirtualDocModuleId(request);
  return {
    importStatement: `import ${replacement} from ${JSON.stringify(moduleId)};`,
    moduleId,
    replacement,
  };
};
/**
 * Generated names never collide with any identifier-like text already in `source`.
 */
export const createVirtualBindingAllocator = (source: string): (() => string) => {
  const identifiers = new Set(source.match(/[A-Za-z_$][\w$]*/g) ?? []);
  let index = 0;
  return () => {
    let candidate = `__typescriptDocgenSchema${index++}`;
    while (identifiers.has(candidate)) {
      candidate = `__typescriptDocgenSchema${index++}`;
    }
    identifiers.add(candidate);
    return candidate;
  };
};

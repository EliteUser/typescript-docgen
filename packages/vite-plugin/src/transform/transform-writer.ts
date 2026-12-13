import type { VirtualModuleRequest, VirtualSchemaReplacement } from "./transform-writer.types";

import { TRANSFORM_WRITER } from "./transform-writer.constants";

const createVirtualDocModuleId = (options: VirtualModuleRequest): string => {
  const { sourceFile, typeName, configHash } = options;

  const params = new URLSearchParams({
    config: configHash,
    source: sourceFile,
    type: typeName,
  });

  return `${TRANSFORM_WRITER.VIRTUAL_DOC_MODULE_PREFIX}?${params.toString()}`;
};

export const isVirtualDocModuleId = (id: string): boolean => {
  return id.startsWith(`${TRANSFORM_WRITER.VIRTUAL_DOC_MODULE_PREFIX}?`);
};

export const toResolvedVirtualDocModuleId = (id: string): string => {
  return `\0${id}`;
};

export const parseVirtualDocModuleId = (id: string): VirtualModuleRequest | undefined => {
  const publicId = id.startsWith(TRANSFORM_WRITER.RESOLVED_VIRTUAL_DOC_MODULE_PREFIX)
    ? id.slice(1)
    : id;

  if (!isVirtualDocModuleId(publicId)) {
    return undefined;
  }

  const params = new URLSearchParams(
    publicId.slice(TRANSFORM_WRITER.VIRTUAL_DOC_MODULE_PREFIX.length + 1),
  );
  const configHash = params.get("config");
  const sourceFile = params.get("source");
  const typeName = params.get("type");

  if (!configHash || !sourceFile || !typeName) {
    return undefined;
  }

  return {
    configHash,
    sourceFile,
    typeName,
  };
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
  const moduleId = createVirtualDocModuleId(request);

  return {
    importStatement: `import ${bindingName} from ${JSON.stringify(moduleId)};`,
    replacement: bindingName,
  };
};

/**
 * Generated names never collide with any identifier-like text already in `source`. Inline output
 * never asks for one, so the source is scanned on the first request.
 */
export const createVirtualBindingAllocator = (source: string): (() => string) => {
  let identifiers: Set<string> | undefined;
  let index = 0;

  return () => {
    identifiers ??= new Set(source.match(/[A-Za-z_$][\w$]*/g) ?? []);

    let candidate = `${TRANSFORM_WRITER.VIRTUAL_BINDING_PREFIX}${index++}`;

    while (identifiers.has(candidate)) {
      candidate = `${TRANSFORM_WRITER.VIRTUAL_BINDING_PREFIX}${index++}`;
    }

    identifiers.add(candidate);

    return candidate;
  };
};

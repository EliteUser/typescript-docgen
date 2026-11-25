export const TRANSFORM_WRITER = {
  VIRTUAL_DOC_MODULE_PREFIX: "virtual:typescript-docgen/schema",
  get RESOLVED_VIRTUAL_DOC_MODULE_PREFIX() {
    return `\0${this.VIRTUAL_DOC_MODULE_PREFIX}`;
  },
  VIRTUAL_BINDING_PREFIX: "__typescriptDocgenSchema",
} as const;

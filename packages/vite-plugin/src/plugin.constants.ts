export const PLUGIN = {
  NAME: "typescript-docgen",
  MESSAGE_PREFIX: "@synthfall/typescript-docgen-vite",
} as const;

export const ErrorMessages = {
  CONFIG_HASH_MISMATCH: (configHash: string, activeConfigHash: string) => {
    return `${PLUGIN.MESSAGE_PREFIX} virtual schema module config hash ${configHash} does not match active config ${activeConfigHash}.`;
  },
  VIRTUAL_MODULE_NOT_LOADED: (typeName: string, sourceFile: string) => {
    return `${PLUGIN.MESSAGE_PREFIX} could not load virtual schema module for ${typeName} from ${sourceFile}.`;
  },
} as const;

export const WarningMessages = {
  RESOLVER_DIAGNOSTICS_TITLE: "resolver diagnostics:",
  UNRESOLVED_CALLS_TITLE: (id: string) => {
    return `left unresolved getDocs() calls in ${id}.`;
  },
} as const;

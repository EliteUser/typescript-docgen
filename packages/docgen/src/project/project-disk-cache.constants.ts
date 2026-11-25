export const PROJECT_DISK_CACHE = {
  FORMAT_VERSION: 1,
  FOLDER: "typescript-docgen",
  LOCKFILES: ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"],
  WRITE_DELAY_MS: 1000,
  MODULE_SYNTAX: /^\s*(?:import|export)\b/m,
  AMBIENT_DECLARATION: /\bdeclare\s+(?:global\b|module\s+["'])/,
} as const;

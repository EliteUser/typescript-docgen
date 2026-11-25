import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@synthfall/typescript-docgen",
        replacement: fileURLToPath(new URL("./packages/docgen/src/index.ts", import.meta.url)),
      },
    ],
  },
  test: {
    fileParallelism: false,
    include: ["packages/*/tests/performance/**/*.perf.ts"],
    maxWorkers: 1,
    testTimeout: 60_000,
  },
});

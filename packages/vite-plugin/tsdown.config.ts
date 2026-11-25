import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  target: "node22.13",
  dts: {
    compilerOptions: {
      composite: false,
    },
  },
  clean: true,
  deps: {
    neverBundle: ["vite", "@synthfall/typescript-docgen"],
    alwaysBundle: ["oxc-walker"],
    onlyBundle: ["oxc-walker"],
  },
});

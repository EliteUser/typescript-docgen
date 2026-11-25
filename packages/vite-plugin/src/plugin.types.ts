import type { DocgenConfig } from "@synthfall/typescript-docgen";

export type DocgenPluginOptions = Partial<DocgenConfig> & {
  /**
   * Emits schema inline or through Vite virtual modules.
   *
   * @default "inline"
   */
  outputMode?: "inline" | "virtual";

  /**
   * Keeps schemas in Vite's `cacheDir` between dev server runs, so that a schema whose files did
   * not change is served without loading TypeScript. Only `vite serve` uses it, and only in a
   * project with a package manager lockfile.
   *
   * @default true
   */
  cache?: boolean;
};

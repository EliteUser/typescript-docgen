import type { DocSchema } from "@synthfall/typescript-docgen";
import type { Plugin, ViteDevServer } from "vite";

import vue from "@vitejs/plugin-vue";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, createServer } from "vite";
import { describe, expect, it, vi } from "vitest";

import type { DocgenPluginOptions } from "../../src/plugin.types";

import {
  normalize,
  writeFiles,
  writeProject,
} from "../../../docgen/tests/support/project.test-utils";
import {
  forgetTypeScript,
  isTypeScriptLoaded,
} from "../../../docgen/tests/support/typescript-load.test-utils";
import { docgenPlugin } from "../../src/plugin";
import { TypeRegistry } from "../../src/registry";
import { consumerCode, parseInlineSchema } from "../support/transform-project-fixture.test-utils";

type TestPluginHook = {
  (...args: unknown[]): unknown;
  call(thisArg: unknown, ...args: unknown[]): unknown;
};

type WaitForDevModuleOptions = {
  server: ViteDevServer;
  path: string;
  predicate: (code: string) => boolean;
};

type SetupPluginOptions = {
  root: string;
  pluginOptions?: DocgenPluginOptions;
  command?: "serve" | "build";
};

const getHook = (plugin: Plugin, name: keyof Plugin): TestPluginHook => {
  const hook = plugin[name];

  if (typeof hook === "function") {
    return hook as TestPluginHook;
  }

  if (hook && typeof hook === "object" && "handler" in hook) {
    return hook.handler as TestPluginHook;
  }

  throw new Error(`Missing ${String(name)} hook`);
};

type TransformOutput = {
  code: string;
  map: {
    sources: string[];
    sourcesContent: string[];
  };
};

/**
 * The part of a hook context every build hook reads outside watch mode.
 */
const BUILD_CONTEXT = { meta: { watchMode: false } };

/**
 * Resolves and starts a plugin, collecting warnings and watched files from its hook contexts.
 */
const setupPlugin = (options: SetupPluginOptions) => {
  const { root, pluginOptions, command = "serve" } = options;

  const plugin = docgenPlugin(pluginOptions);
  const warnings: string[] = [];
  const watched: string[] = [];
  const context = {
    ...BUILD_CONTEXT,
    warn: (message: string) => {
      return warnings.push(message);
    },
    addWatchFile: (file: string) => {
      return watched.push(normalize(file));
    },
  };
  getHook(
    plugin,
    "configResolved",
  )({
    root,
    command,
  } as never);
  getHook(plugin, "buildStart").call(context as never, {} as never);

  return {
    plugin,
    warnings,
    watched,
    transform: async (code: string, id: string) => {
      return (await getHook(plugin, "transform").call(
        context as never,
        code,
        id,
      )) as TransformOutput | null;
    },
    /**
     * Runs one `hotUpdate` event against a module graph containing `moduleIds`.
     */
    hotUpdate: async (file: string, moduleIds: string[]) => {
      const modules = new Map(moduleIds.map((id) => [id, { id }]));
      const invalidated: unknown[] = [];
      const moduleGraph = {
        getModuleById: (id: string) => {
          return modules.get(id);
        },
        invalidateModule: (module: unknown) => {
          return invalidated.push(module);
        },
      };
      const returned = (await getHook(plugin, "hotUpdate").call(
        { environment: { moduleGraph } } as never,
        {
          file,
          timestamp: Date.now(),
          modules: [],
          read: () => {
            return "";
          },
          server: { moduleGraph },
        } as never,
      )) as unknown[];

      return {
        returned,
        invalidated,
        modules: [...modules.values()],
      };
    },
  };
};

const virtualModuleId = (code: string): string => {
  const moduleId = code.match(/from "(virtual:[^"]+)"/)?.[1];

  if (!moduleId) {
    throw new Error(`Expected a virtual schema import in:\n${code}`);
  }

  return moduleId;
};

const startDevServer = async (root: string, plugin = docgenPlugin()): Promise<ViteDevServer> => {
  const server = await createServer({
    configFile: false,
    logLevel: "silent",
    root,
    plugins: [plugin],
    resolve: {
      alias: [
        {
          find: "@synthfall/typescript-docgen",
          replacement: join(__dirname, "..", "..", "..", "docgen", "src", "index.ts"),
        },
      ],
    },
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
    },
  });
  await server.listen();

  return server;
};

const fetchDevModule = async (server: ViteDevServer, path: string): Promise<string> => {
  const address = server.httpServer?.address();

  if (!address || typeof address === "string") {
    throw new Error("Vite dev server did not expose a TCP address");
  }

  const response = await fetch(`http://127.0.0.1:${address.port}${path}`);

  if (!response.ok) {
    throw new Error(`Expected ${path} to load, got ${response.status}\n${await response.text()}`);
  }

  return response.text();
};

const waitForDevModule = async (options: WaitForDevModuleOptions): Promise<string> => {
  const { server, path, predicate } = options;

  const started = Date.now();
  let lastCode = "";

  while (Date.now() - started < 5_000) {
    lastCode = await fetchDevModule(server, `${path}?t=${Date.now()}`);

    if (predicate(lastCode)) {
      return lastCode;
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Timed out waiting for transformed ${path}. Last code:\n${lastCode}`);
};

/**
 * Where the plugin keeps schemas under Vite's default `cacheDir` of a root without `package.json`.
 */
const CACHE_DIR = ".vite/typescript-docgen";

const BUTTON_CONSUMER = consumerCode(
  "import type { ButtonProps } from './button'",
  "export const docs = getDocs<ButtonProps>()",
);

const ALIAS_CONSUMER = consumerCode(
  "import type { ButtonProps } from '@shared/button'",
  "export const docs = getDocs<ButtonProps>()",
);

const MISSING_EXTERNAL_SOURCE =
  "import type { MissingExternal } from 'missing-external'\nexport interface UnusedProps { value: MissingExternal }\n";

describe("[Plugin] docgenPlugin", () => {
  describe("Lifecycle", () => {
    it("Disposes the registry semantic service when the dev server closes", async () => {
      const plugin = docgenPlugin();
      const httpServer = new EventEmitter();

      getHook(
        plugin,
        "configResolved",
      )({
        root: writeProject(),
        command: "serve",
      } as never);
      await getHook(plugin, "configureServer").call({} as never, { httpServer } as never);
      getHook(plugin, "buildStart").call(BUILD_CONTEXT as never, {} as never);
      httpServer.emit("close");

      expect(() =>
        getHook(plugin, "buildStart").call(BUILD_CONTEXT as never, {} as never),
      ).not.toThrow();
    });

    it("Registers schema dependency files with Vite's watcher", async () => {
      const root = writeProject({
        "tokens.ts": "export type TokenName = 'primary' | 'secondary'\n",
        "base.ts":
          "import type { TokenName } from './tokens'\nexport interface BaseProps { token?: TokenName }\n",
        "public.ts":
          "import type { BaseProps } from './base'\nexport interface PublicProps extends BaseProps { label: string }\n",
      });
      const { transform, watched } = setupPlugin({
        root,
      });
      await transform(
        consumerCode(
          "import type { PublicProps } from './public'",
          "export const docs = getDocs<PublicProps>()",
        ),
        join(root, "main.tsx"),
      );

      expect(watched).toEqual(
        expect.arrayContaining(
          ["public.ts", "base.ts", "tokens.ts"].map((file) => normalize(join(root, file))),
        ),
      );
    });

    it("Transforms Vue SFC script setup blocks and watches their dependencies", async () => {
      const root = writeProject({
        "button.ts": "export interface ButtonProps { label: string }\n",
      });
      const consumerFile = join(root, "ButtonDocs.vue");
      const code = `<template>\n  <pre>{{ docs }}</pre>\n</template>\n\n<script setup lang="ts">\n${BUTTON_CONSUMER}\n</script>\n`;
      const { transform, watched } = setupPlugin({
        root,
      });
      const transformed = await transform(code, consumerFile);

      expect(transformed!.map).toMatchObject({
        sources: [normalize(consumerFile)],
        sourcesContent: [code],
      });
      expect(transformed!.code).toContain("<template>\n  <pre>{{ docs }}</pre>");
      expect(transformed!.code).toContain("export const docs = JSON.parse(");
      expect(watched).toContain(normalize(join(root, "button.ts")));
    });

    it("Builds both Vue script blocks through the production Vite and Vue pipeline", async () => {
      const root = writeProject({
        "src/types.ts":
          "export interface ButtonProps { label: string }\nexport interface LinkProps { href: string }\n",
        "src/App.vue": `<script lang="ts">
${consumerCode("import type { ButtonProps } from './types'", "const buttonDocs = getDocs<ButtonProps>()", "console.log(buttonDocs)")}
</script>
<script setup lang="ts">
${consumerCode("import type { LinkProps } from './types'", "const linkDocs = getDocs<LinkProps>()", "console.log(linkDocs)")}
</script>
<template><main>dual block</main></template>
`,
        "src/main.ts":
          "import { createApp } from 'vue'\nimport App from './App.vue'\ncreateApp(App).mount('#app')\n",
        "index.html":
          '<!doctype html><div id="app"></div><script type="module" src="/src/main.ts"></script>\n',
      });

      await build({
        root,
        logLevel: "silent",
        plugins: [docgenPlugin(), vue()],
        resolve: {
          alias: {
            vue: join(__dirname, "../../../..", "node_modules/vue/dist/vue.runtime.esm-bundler.js"),
          },
        },
        build: { minify: false },
      });

      const assetsDir = join(root, "dist", "assets");
      const output = readdirSync(assetsDir)
        .filter((fileName) => fileName.endsWith(".js"))
        .map((fileName) => readFileSync(join(assetsDir, fileName), "utf-8"))
        .join("\n");

      for (const text of ["ButtonProps", "LinkProps", "label", "href"]) {
        expect(output).toContain(text);
      }

      expect(output).not.toContain("getDocs(");
    });

    it("Keeps the project between vite build --watch rebuilds", async () => {
      const root = writeProject({
        "base.ts": "export interface BaseProps { firstProbe?: string }\n",
        "button.ts":
          "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { label: string }\n",
        "main.ts": BUTTON_CONSUMER,
      });
      const dispose = vi.spyOn(TypeRegistry.prototype, "dispose");
      const outputs: string[] = [];
      let built: (() => void) | undefined;
      const nextBuild = () => {
        return new Promise<void>((resolve) => (built = resolve));
      };
      const capture: Plugin = {
        name: "capture-output",
        generateBundle(_options, bundle) {
          outputs.push(
            Object.values(bundle)
              .map((output) => {
                return output.type === "chunk" ? output.code : "";
              })
              .join("\n"),
          );
          built?.();
        },
      };
      const firstBuild = nextBuild();
      const watcher = (await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [docgenPlugin(), capture],
        build: {
          write: false,
          minify: false,
          watch: {},
          rollupOptions: { input: join(root, "main.ts") },
        },
      })) as unknown as { close: () => Promise<void> };

      try {
        await firstBuild;
        const rebuild = nextBuild();
        writeFileSync(
          join(root, "base.ts"),
          "export interface BaseProps { secondProbe?: string }\n",
        );
        await rebuild;
        expect(dispose).not.toHaveBeenCalled();
      } finally {
        await watcher.close();
        dispose.mockRestore();
      }

      expect(outputs[0]).toContain("firstProbe");
      expect(outputs.at(-1)).toContain("secondProbe");
      expect(outputs.at(-1)).not.toContain("firstProbe");
    });

    it("Serves a restarted dev server from the cache without loading TypeScript", async () => {
      const root = writeProject({
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "src/main.tsx": BUTTON_CONSUMER,
        "src/button.ts":
          "export interface ButtonProps {\n  /** Cached label. */\n  label: string\n}\n",
      });
      const first = await startDevServer(root);
      const cold = await fetchDevModule(first, "/src/main.tsx").finally(() => first.close());
      expect(existsSync(join(root, CACHE_DIR))).toBe(true);

      forgetTypeScript();
      const fresh = await import("../../src/plugin");
      const second = await startDevServer(root, fresh.docgenPlugin());
      const warm = await fetchDevModule(second, "/src/main.tsx").finally(() => second.close());

      expect(cold).toContain("Cached label.");
      expect(warm).toBe(cold);
      expect(isTypeScriptLoaded()).toBe(false);
    }, 15_000);

    it.each<{
      name: string;
      run: (root: string) => Promise<unknown>;
    }>([
      {
        name: "with cache: false",
        run: async (root) => {
          const server = await startDevServer(root, docgenPlugin({ cache: false }));
          await fetchDevModule(server, "/main.ts").finally(() => server.close());
        },
      },
      {
        name: "under vite build",
        run: (root) => {
          return build({
            root,
            configFile: false,
            logLevel: "silent",
            plugins: [docgenPlugin()],
            build: {
              write: false,
              rollupOptions: { input: join(root, "main.ts") },
            },
          });
        },
      },
    ])("Writes no cache $name", async ({ run }) => {
      const root = writeProject({
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "main.ts": BUTTON_CONSUMER,
        "button.ts": "export interface ButtonProps { label: string }\n",
      });
      await run(root);
      expect(existsSync(join(root, CACHE_DIR))).toBe(false);
    });

    it.each<{
      name: string;
      files: Record<string, string>;
      options?: DocgenPluginOptions;
      error?: RegExp;
    }>([
      {
        name: "ignores a malformed source file no getDocs() call uses",
        files: { "broken.ts": "export interface BrokenProps { label: string\n" },
      },
      {
        name: "fails for a missing explicit tsconfig",
        files: {},
        options: { tsconfig: "./missing.tsconfig.json" },
        error: /tsconfig-not-found.*missing\.tsconfig\.json/s,
      },
      {
        name: "accepts a BOM-prefixed tsconfig",
        files: { "tsconfig.json": '﻿{"compilerOptions":{"strict":true},"include":["*.ts"]}' },
        options: { tsconfig: "./tsconfig.json" },
      },
      {
        name: "ignores unrelated scanned module misses",
        files: { "src/unused.ts": MISSING_EXTERNAL_SOURCE },
      },
    ])("Build startup $name", ({ files, options, error }) => {
      const root = writeProject(files);

      if (error) {
        expect(() => {
          return setupPlugin({
            root,
            pluginOptions: options,
            command: "build",
          });
        }).toThrow(error);
      } else {
        const { plugin } = setupPlugin({
          root,
          pluginOptions: options,
          command: "build",
        });
        getHook(plugin, "buildEnd").call(BUILD_CONTEXT as never);
      }
    });

    it("Starts a vite build --watch rebuild after the call using a malformed file is removed", () => {
      const root = writeProject({ "types.ts": "export interface BrokenProps { label: string\n" });
      const plugin = docgenPlugin();
      const context = { meta: { watchMode: true } };
      const consumer = join(root, "main.ts");
      const buildStart = () => {
        return getHook(plugin, "buildStart").call(context as never, {} as never);
      };
      getHook(
        plugin,
        "configResolved",
      )({
        root,
        command: "build",
      } as never);
      buildStart();
      expect(() => {
        return getHook(plugin, "transform").call(
          context as never,
          consumerCode(
            "import type { BrokenProps } from './types'",
            "export const docs = getDocs<BrokenProps>()",
          ),
          consumer,
        );
      }).toThrow(/source-parse-failed/);

      getHook(plugin, "watchChange").call(context as never, consumer, { event: "update" });
      expect(buildStart).not.toThrow();
      expect(getHook(plugin, "transform").call(context as never, "export {}", consumer)).toBeNull();
    });

    it("Fails a production transform for semantic tsconfig diagnostics", () => {
      const root = writeProject({
        "tsconfig.json": JSON.stringify({
          compilerOptions: { strict: true },
          include: [123],
        }),
        "types.ts":
          "declare function createButtonProps(): { label: string }\nexport type ButtonProps = ReturnType<typeof createButtonProps>\n",
      });
      const { plugin } = setupPlugin({
        root,
        pluginOptions: undefined,
        command: "build",
      });
      const code = consumerCode(
        "import type { ButtonProps } from './types'",
        "export const docs = getDocs<ButtonProps>()",
      );

      expect(() =>
        getHook(plugin, "transform").call({} as never, code, join(root, "main.tsx")),
      ).toThrow(/tsconfig-invalid.*include/s);
    });

    it.each<{
      name: string;
      files: Record<string, string>;
      options?: DocgenPluginOptions;
      code: string;
      keepsCode: boolean;
      warnings: RegExp[];
      absent?: string;
    }>([
      {
        name: "a malformed imported type source",
        files: { "button.ts": "export interface ButtonProps { label: string\n" },
        code: BUTTON_CONSUMER,
        keepsCode: true,
        warnings: [/source-parse-failed.*button\.ts/s],
      },
      {
        name: "a missing tsconfig",
        files: {},
        options: { tsconfig: "./missing.tsconfig.json" },
        code: ALIAS_CONSUMER,
        keepsCode: false,
        warnings: [
          /tsconfig-not-found.*missing\.tsconfig\.json/s,
          /left unresolved getDocs\(\) calls/,
        ],
      },
      {
        name: "a missing type without stale startup misses",
        files: { "unused.ts": MISSING_EXTERNAL_SOURCE },
        code: consumerCode("export const docs = getDocs<MissingProps>()"),
        keepsCode: false,
        warnings: [/MissingProps/],
        absent: "missing-external",
      },
    ])("Warns in dev for $name and stays recoverable", async (testCase) => {
      const root = writeProject(testCase.files);
      const consumerFile = join(root, "main.tsx");
      const { transform, warnings } = setupPlugin({
        root,
        pluginOptions: testCase.options,
      });
      const transformed = await transform(testCase.code, consumerFile);

      if (testCase.keepsCode) {
        expect(transformed).toMatchObject({
          code: testCase.code,
          map: {
            sources: [normalize(consumerFile)],
            sourcesContent: [testCase.code],
          },
        });
      } else {
        expect(transformed).toBeNull();
      }

      for (const warning of testCase.warnings) {
        expect(warnings.join("\n")).toMatch(warning);
      }

      if (testCase.absent) {
        expect(warnings.join("\n")).not.toContain(testCase.absent);
      }
    });

    it("Resolves explicit relative tsconfig paths from the Vite root", async () => {
      const root = writeProject({
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@shared/*": ["src/shared/*"] },
          },
        }),
        "src/shared/button.ts":
          "export interface ButtonProps {\n  /** Root alias label. */\n  label: string\n}\n",
      });
      const { transform } = setupPlugin({
        root,
        pluginOptions: { tsconfig: "./tsconfig.json" },
      });
      const transformed = await transform(ALIAS_CONSUMER, join(root, "src", "main.tsx"));

      expect(parseInlineSchema(transformed!.code).entries[0].properties[0].description).toBe(
        "Root alias label.",
      );
    });
  });

  describe("Hot updates", () => {
    it.each(["inline", "virtual"] as const)(
      "Refreshes branch-only documentation in %s mode",
      async (outputMode) => {
        const root = writeProject({
          "branch.ts": "export interface Many {\n  /** Before. */\n  value: string[]\n}",
          "button.ts":
            "import type { Many } from './branch'\ntype Single = {\n  /** Single. */\n  value: string\n}\nexport type ButtonProps = Single | Many",
        });
        const { plugin, transform, hotUpdate } = setupPlugin({
          root,
          pluginOptions: { outputMode },
        });
        const consumer = join(root, "main.tsx");
        const branch = join(root, "branch.ts");
        const ids = [normalize(consumer)];
        const readSchema = async () => {
          const result = await transform(BUTTON_CONSUMER, consumer);
          if (outputMode === "inline") {
            return parseInlineSchema(result!.code);
          }
          const id = `\0${virtualModuleId(result!.code)}`;
          ids[1] = id;
          return parseInlineSchema((await getHook(plugin, "load").call({} as never, id)) as string);
        };
        const before = await readSchema();
        expect(before.related).toContainEqual(
          expect.objectContaining({
            name: "Many",
            properties: [expect.objectContaining({ description: "Before." })],
          }),
        );
        writeFileSync(branch, "export interface Many {\n  /** After. */\n  value: string[]\n}");
        const { invalidated, modules } = await hotUpdate(branch, ids);
        expect(invalidated).toEqual(expect.arrayContaining(modules));
        const after = await readSchema();
        expect(after.entries).toEqual(before.entries);
        expect(after.related).toContainEqual(
          expect.objectContaining({
            name: "Many",
            properties: [expect.objectContaining({ description: "After." })],
          }),
        );
      },
    );

    it("Hard-invalidates affected consumers before returning them", async () => {
      const root = writeProject({
        "button.ts": "export interface ButtonProps {\n  /** @default m */\n  size?: string\n}\n",
      });
      const consumerFile = join(root, "main.tsx");
      const { transform, hotUpdate } = setupPlugin({
        root,
      });
      await transform(BUTTON_CONSUMER, consumerFile);

      writeFileSync(
        join(root, "button.ts"),
        "export interface ButtonProps {\n  /** @default s */\n  size?: string\n}\n",
      );
      const { returned, invalidated, modules } = await hotUpdate(join(root, "button.ts"), [
        normalize(consumerFile),
      ]);

      expect(returned).toEqual(modules);
      expect(invalidated).toEqual(modules);
    });

    it("Invalidates consumers when a related type's barrel changes", async () => {
      const root = writeProject({
        "b1.ts": "export interface B { first: string }",
        "b2.ts": "export interface B { second: number }",
        "barrel.ts": "export type { B } from './b1'",
        "a.ts": "import type { B } from './barrel'; export interface A { b: B }",
        "root.ts": "import type { A } from './a'; export interface Root { a: A }",
      });
      const consumerFile = join(root, "consumer.ts");
      const { transform, hotUpdate, watched } = setupPlugin({
        root,
      });
      await transform(
        consumerCode("import type { Root } from './root'", "export const docs = getDocs<Root>()"),
        consumerFile,
      );
      expect(watched).toContain(normalize(join(root, "barrel.ts")));

      writeFileSync(join(root, "barrel.ts"), "export type { B } from './b2'");
      const { returned, modules } = await hotUpdate(join(root, "barrel.ts"), [
        normalize(consumerFile),
      ]);
      expect(returned).toEqual(modules);
    });

    it("Invalidates consumers when the imported type loses its export", async () => {
      const root = writeProject({
        "item.ts": "interface Item { a: string }\nexport type { Item }\n",
      });
      const consumerFile = join(root, "consumer.ts");
      const { transform, hotUpdate } = setupPlugin({
        root,
      });
      await transform(
        consumerCode("import type { Item } from './item'", "export const docs = getDocs<Item>()"),
        consumerFile,
      );

      writeFileSync(join(root, "item.ts"), "interface Item { a: string }\nexport {}\n");
      const { returned, modules } = await hotUpdate(join(root, "item.ts"), [
        normalize(consumerFile),
      ]);
      expect(returned).toEqual(modules);
    });

    it("Refreshes core once across Vite 8 environments for one file event", async () => {
      const root = writeProject({ "types.ts": "export interface Props { label: string }" });
      const consumerFile = join(root, "consumer.ts");
      const { plugin, transform } = setupPlugin({
        root,
      });
      await transform(
        consumerCode(
          "import type { Props } from './types'",
          "export const docs = getDocs<Props>()",
        ),
        consumerFile,
      );
      writeFileSync(join(root, "types.ts"), "export interface Props { changed: string }");
      const refresh = vi.spyOn(TypeRegistry.prototype, "invalidateFile");
      const module = { id: normalize(consumerFile) };
      const moduleGraph = {
        getModuleById: (id: string) => {
          return id === module.id ? module : undefined;
        },
        invalidateModule() {},
      };
      const event = {
        file: join(root, "types.ts"),
        modules: [],
        timestamp: Date.now(),
        server: {},
      };

      try {
        const hook = getHook(plugin, "hotUpdate");

        for (let environment = 0; environment < 2; environment++) {
          expect(
            await hook.call({ environment: { moduleGraph } } as never, event as never),
          ).toContain(module);
        }

        expect(refresh).toHaveBeenCalledTimes(1);
      } finally {
        refresh.mockRestore();
      }
    });

    it("Rebuilds the registry and invalidates consumers when tsconfig changes", async () => {
      const aliasTo = (target: string) => {
        return JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@shared/*": [target] },
          },
        });
      };
      const root = writeProject({
        "src/a/button.ts": "export interface ButtonProps { label: string }\n",
        "src/b/button.ts": "export interface ButtonProps { label: string }\n",
        "tsconfig.json": aliasTo("src/a/*"),
      });
      const consumerFile = join(root, "src", "main.tsx");
      writeFileSync(consumerFile, ALIAS_CONSUMER);
      const { transform, hotUpdate } = setupPlugin({
        root,
      });
      await transform(ALIAS_CONSUMER, consumerFile);

      writeFileSync(join(root, "tsconfig.json"), aliasTo("src/b/*"));
      const { returned, invalidated, modules } = await hotUpdate(join(root, "tsconfig.json"), [
        normalize(consumerFile),
      ]);

      expect(returned).toEqual(modules);
      expect(invalidated).toEqual(modules);
    });

    it("Invalidates unresolved consumers when a missing tsconfig becomes valid", async () => {
      const root = writeProject();
      const consumerFile = join(root, "src", "main.tsx");
      writeFiles(root, { "src/main.tsx": ALIAS_CONSUMER });
      const { transform, hotUpdate } = setupPlugin({
        root,
        pluginOptions: { tsconfig: "./tsconfig.json" },
      });
      expect(await transform(ALIAS_CONSUMER, consumerFile)).toBeNull();

      writeFiles(root, {
        "src/shared/button.ts": "export interface ButtonProps { label: string }\n",
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@shared/*": ["src/shared/*"] },
          },
        }),
      });
      const { returned, modules } = await hotUpdate(join(root, "tsconfig.json"), [
        normalize(consumerFile),
      ]);
      expect(returned).toEqual(modules);
    });

    it("Recovers consumers through a live Vite dev server HMR cycle", async () => {
      const buttonSource = (...members: string[]) => {
        return `export interface ButtonProps {\n${members.join("\n")}\n}\n`;
      };
      const root = writeProject({
        "src/main.tsx": BUTTON_CONSUMER,
        "src/button.ts": buttonSource("  /** Initial label. */", "  label: string"),
      });
      const typesFile = join(root, "src", "button.ts");
      const server = await startDevServer(root);

      try {
        const initial = await fetchDevModule(server, "/src/main.tsx");
        expect(initial).toContain("Initial label.");
        expect(initial).not.toContain("getDocs<ButtonProps>()");

        writeFileSync(
          typesFile,
          "export interface OtherProps { /** Different type. */ label: string }\n",
        );
        await waitForDevModule({
          server,
          path: "/src/main.tsx",
          predicate: (code) => {
            return code.includes("getDocs()") && !code.includes("Initial label.");
          },
        });

        writeFileSync(
          typesFile,
          buttonSource(
            "  label: string",
            "  /** Restored through live HMR. */",
            "  restored: boolean",
          ),
        );
        const restored = await waitForDevModule({
          server,
          path: "/src/main.tsx",
          predicate: (code) => {
            return code.includes("Restored through live HMR.");
          },
        });
        expect(restored).not.toContain("getDocs()");
      } finally {
        await server.close();
      }
    }, 15_000);

    it("Sends no update for an edit that leaves the schema as it was", async () => {
      const root = writeProject({
        "src/main.tsx": BUTTON_CONSUMER,
        "src/button.ts":
          "import type { Base } from './base'\nexport interface ButtonProps extends Base { label: string }\n",
        "src/base.ts": "export interface Base { base: string }\n",
      });
      const server = await startDevServer(root);

      try {
        await fetchDevModule(server, "/src/main.tsx");
        const send = vi.spyOn(server.environments.client.hot, "send");
        await new Promise((resolve) => setTimeout(resolve, 200));

        for (const file of ["base.ts", "button.ts"]) {
          const path = join(root, "src", file);
          writeFileSync(path, `${readFileSync(path, "utf8")}export type Unrelated = string\n`);
          await new Promise((resolve) => setTimeout(resolve, 400));
        }

        expect(send).not.toHaveBeenCalled();

        writeFileSync(
          join(root, "src", "base.ts"),
          "export interface Base {\n  /** Shown after an edit. */\n  base: string\n}\n",
        );
        await waitForDevModule({
          server,
          path: "/src/main.tsx",
          predicate: (code) => {
            return code.includes("Shown after an edit.");
          },
        });
        expect(send).toHaveBeenCalled();
      } finally {
        await server.close();
      }
    }, 15_000);

    it("Recovers object targets when a missing file or directory index is created", async () => {
      const workspace = writeProject({
        "app/src/main.tsx": consumerCode(
          "export const fileDocs = getDocs({ path: './missing', symbol: 'FileProps' })",
          "export const indexDocs = getDocs({ path: './directory', symbol: 'IndexProps' })",
          "export const sharedDocs = getDocs({ path: '../../shared/newdir', symbol: 'SharedProps' })",
        ),
        "shared/.keep": "",
      });
      const srcDir = join(workspace, "app", "src");
      const server = await startDevServer(join(workspace, "app"));

      try {
        expect(await fetchDevModule(server, "/src/main.tsx")).toContain("getDocs(");
        await new Promise((resolve) => setTimeout(resolve, 200));

        writeFiles(srcDir, {
          "missing.ts":
            "export interface FileProps {\n  /** File created. */\n  label: string\n}\n",
        });
        expect(
          await waitForDevModule({
            server,
            path: "/src/main.tsx",
            predicate: (code) => {
              return code.includes("File created.");
            },
          }),
        ).toContain("getDocs(");

        writeFiles(srcDir, {
          "directory/index.ts":
            "export interface IndexProps {\n  /** Index created. */\n  count: number\n}\n",
        });
        expect(
          await waitForDevModule({
            server,
            path: "/src/main.tsx",
            predicate: (code) => {
              return code.includes("Index created.");
            },
          }),
        ).toContain("File created.");

        writeFiles(workspace, {
          "shared/newdir/index.ts":
            "export interface SharedProps {\n  /** Shared directory created. */\n  shared: boolean\n}\n",
        });
        expect(
          await waitForDevModule({
            server,
            path: "/src/main.tsx",
            predicate: (code) => {
              return code.includes("Shared directory created.");
            },
          }),
        ).toContain("Index created.");

        unlinkSync(join(srcDir, "missing.ts"));
        const removed = await waitForDevModule({
          server,
          path: "/src/main.tsx",
          predicate: (code) => {
            return code.includes("getDocs(") && !code.includes("File created.");
          },
        });
        expect(removed).toContain("Index created.");
        expect(removed).toContain("Shared directory created.");
      } finally {
        await server.close();
      }
    }, 15_000);

    it("Recovers when an external schema dependency changes outside Vite's module graph", async () => {
      const workspace = writeProject();
      const baseFile = join(workspace, "shared", "base.ts");
      const publicFile = join(workspace, "shared", "public.ts");
      const baseSource = (label: string) => {
        return `export interface BaseProps {\n  /** ${label} inherited external value. */\n  externalValue: string\n}\n`;
      };
      writeFiles(workspace, {
        "app/src/main.tsx": consumerCode(
          `import type { PublicProps } from '${normalize(publicFile)}'`,
          "export const docs = getDocs<PublicProps>()",
        ),
        "shared/public.ts": `import type { BaseProps } from '${normalize(baseFile)}'\nexport interface PublicProps extends BaseProps { label: string }\n`,
        "shared/base.ts": baseSource("Initial"),
      });
      const server = await startDevServer(join(workspace, "app"));

      try {
        expect(await fetchDevModule(server, "/src/main.tsx")).toContain(
          "Initial inherited external value.",
        );
        expect(server.moduleGraph.getModuleById(normalize(baseFile))).toBeUndefined();

        writeFileSync(baseFile, baseSource("Updated"));
        const updated = await waitForDevModule({
          server,
          path: "/src/main.tsx",
          predicate: (code) => {
            return code.includes("Updated inherited external value.");
          },
        });
        expect(updated).not.toContain("Initial inherited external value.");
      } finally {
        await server.close();
      }
    }, 15_000);
  });

  describe("Call positions", () => {
    it.each(["\n", "\r\n"])("Reports each invalid call with %j line endings", async (eol) => {
      const root = writeProject({});
      const id = join(root, "consumer.tsx");
      const { transform, warnings } = setupPlugin({ root });
      const code = consumerCode(
        "/*привет*/ getDocs()",
        "  getDocs<string>()",
        "getDocs(dynamic)",
        "function f(){ type Local = {}; getDocs<Local>() }",
      ).replaceAll("\n", eol);

      await transform(code, id);
      const warning = warnings.join("\n");

      expect(warning).toContain(`${id}:2:12 getDocs call`);
      expect(warning).toContain(`${id}:3:3 getDocs<string>`);
      expect(warning).toContain(`${id}:4:1 getDocs options`);
      expect(warning).toContain(`${id}:5:32 getDocs<Local>`);
    });

    it("Counts lines and columns of both Vue script blocks from the start of the file", async () => {
      const root = writeProject({});
      const id = join(root, "Example.vue");
      const { transform, warnings } = setupPlugin({ root });
      const code = [
        "<template />",
        "<script lang='ts'>getDocs(); import { getDocs } from '@synthfall/typescript-docgen'</script>",
        "<script setup lang='ts'>",
        consumerCode("  getDocs()"),
        "</script>",
      ].join("\n");

      await transform(code, id);
      const warning = warnings.join("\n");

      expect(warning).toContain(`${id}:2:19 getDocs call`);
      expect(warning).toContain(`${id}:5:3 getDocs call`);
    });

    it("Includes the position in build errors", async () => {
      const root = writeProject({});
      const id = join(root, "consumer.ts");
      const { transform } = setupPlugin({
        root,
        command: "build",
      });
      const code = "getDocs(); import { getDocs } from '@synthfall/typescript-docgen'";

      await expect(transform(code, id)).rejects.toThrow(`${id}:1:1 getDocs call`);
    });
  });

  describe("Source paths", () => {
    const ASSET_TAG = {
      filePath: "/images/a.svg",
      nested: [
        {
          source: { filePath: "/source" },
          target: { filePath: "/target" },
        },
      ],
    };

    const setupButtonProject = (folder: string, outputMode: DocgenPluginOptions["outputMode"]) => {
      const workspace = writeProject({
        [`${folder}/ui/item.ts`]: "export interface Item { outer: string }\n",
        [`${folder}/app/item.ts`]: "export interface Item { inner: string }\n",
        [`${folder}/app/button.ts`]: [
          "import type { Item } from './item'",
          "import type { Item as OuterItem } from '../ui/item'",
          "/** @asset icon */",
          "export interface ButtonProps { inner: Item; outer: OuterItem }",
        ].join("\n"),
      });
      const root = join(workspace, folder, "app");
      const { plugin, transform } = setupPlugin({
        root,
        pluginOptions: {
          outputMode,
          tags: {
            asset: () => {
              return ASSET_TAG;
            },
          },
        },
      });

      return {
        transform: async (code: string): Promise<string> => {
          return (await transform(code, join(root, "main.tsx")))!.code;
        },
        loadVirtual: async (code: string): Promise<DocSchema> => {
          const id = `\0${virtualModuleId(code)}`;

          return parseInlineSchema((await getHook(plugin, "load").call({}, id)) as string);
        },
      };
    };

    const readSchema = async (
      folder: string,
      outputMode: DocgenPluginOptions["outputMode"],
    ): Promise<DocSchema> => {
      const { transform, loadVirtual } = setupButtonProject(folder, outputMode);
      const code = await transform(BUTTON_CONSUMER);

      return outputMode === "virtual" ? loadVirtual(code) : parseInlineSchema(code);
    };

    it.each(["inline", "virtual"] as const)(
      "Are relative to the Vite root and keep links resolvable in %s mode",
      async (outputMode) => {
        const schema = await readSchema("project", outputMode);

        expect(schema.entries[0].source.filePath).toBe("button.ts");
        expect(schema.entries[0].properties.map(({ type }) => type)).toMatchObject([
          { kind: "reference", target: { name: "Item", filePath: "item.ts" } },
          { kind: "reference", target: { name: "Item", filePath: "../ui/item.ts" } },
        ]);
        expect(
          schema.related?.map(({ name, source, properties }) => {
            return [name, source.filePath, properties[0].name];
          }),
        ).toEqual(
          expect.arrayContaining([
            ["Item", "item.ts", "inner"],
            ["Item", "../ui/item.ts", "outer"],
          ]),
        );
        expect(schema.entries[0].tags.asset).toEqual(ASSET_TAG);
        expect(await readSchema("deeper/nested/project", outputMode)).toEqual(schema);
      },
    );

    it.each(["inline", "virtual"] as const)(
      "Are the same in a batch and leave its metadata as written in %s mode",
      async (outputMode) => {
        const { transform, loadVirtual } = setupButtonProject("project", outputMode);
        const code = await transform(
          consumerCode(
            "export const docs = getDocs([{ path: './button', symbol: 'ButtonProps', filePath: '/images/meta.svg' }])",
          ),
        );
        const schema = await readSchema("project", outputMode);

        expect(code).toContain("/images/meta.svg");
        expect(
          outputMode === "virtual" ? await loadVirtual(code) : parseInlineSchema(code)[0].docs,
        ).toEqual(schema);
      },
    );
  });

  describe("Virtual modules", () => {
    it("Loads hostile documentation through a resolved virtual schema module", async () => {
      const hostile = 'quote " backtick ` interpolation ${value} </script> line separator end';
      const root = writeProject({
        "button.ts": `export interface ButtonProps {\n  /** ${hostile} */\n  label: string\n}\n`,
      });
      const { plugin, transform } = setupPlugin({
        root,
        pluginOptions: { outputMode: "virtual" },
      });
      const transformed = await transform(BUTTON_CONSUMER, join(root, "main.tsx"));

      expect(transformed!.code).not.toContain("JSON.parse(");
      expect(transformed!.code).not.toContain("getDocs<ButtonProps>");
      const moduleId = virtualModuleId(transformed!.code);
      expect(moduleId).toContain("config=");

      const resolvedId = await getHook(plugin, "resolveId").call({} as never, moduleId, undefined);
      expect(resolvedId).toBe(`\0${moduleId}`);
      const loaded = (await getHook(plugin, "load").call({} as never, resolvedId)) as string;
      expect(parseInlineSchema(loaded).entries[0].properties[0].description).toBe(hostile);
      expect(() => new Function(loaded.replace("export default", "return"))).not.toThrow();
    });

    it("Changes virtual schema module ids when schema-affecting plugin options change", async () => {
      const root = writeProject({
        "button.ts": "export interface ButtonProps { label: string }\n",
      });
      const moduleIdFor = async (maxDepth: number) => {
        const { transform } = setupPlugin({
          root,
          pluginOptions: {
            outputMode: "virtual",
            maxDepth,
          },
        });

        return virtualModuleId((await transform(BUTTON_CONSUMER, join(root, "main.tsx")))!.code);
      };

      expect(await moduleIdFor(1)).not.toBe(await moduleIdFor(2));
    });

    it("Invalidates virtual schema modules with their consumers", async () => {
      const root = writeProject({
        "button.ts": "export interface ButtonProps { label: string }\n",
      });
      const consumerFile = join(root, "main.tsx");
      const { plugin, transform, hotUpdate } = setupPlugin({
        root,
        pluginOptions: { outputMode: "virtual" },
      });
      const transformed = await transform(BUTTON_CONSUMER, consumerFile);
      const resolvedVirtualId = `\0${virtualModuleId(transformed!.code)}`;
      await getHook(plugin, "load").call({} as never, resolvedVirtualId);

      writeFileSync(
        join(root, "button.ts"),
        "export interface ButtonProps { label: string; added: boolean }\n",
      );
      const { returned, invalidated, modules } = await hotUpdate(join(root, "button.ts"), [
        normalize(consumerFile),
        resolvedVirtualId,
      ]);

      expect(returned).toEqual(expect.arrayContaining(modules));
      expect(invalidated).toEqual(expect.arrayContaining(modules));
    });
  });
});

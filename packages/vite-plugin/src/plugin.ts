import type { EnvironmentModuleNode, Plugin, ViteDevServer } from "vite";

import { formatDocgenDiagnostic, resolveConfig } from "@synthfall/typescript-docgen";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve as resolvePath } from "node:path";

import type { DocgenPluginOptions } from "./plugin.types";
import type { TransformOptions } from "./transform";

import { ErrorMessages, PLUGIN, WarningMessages } from "./plugin.constants";
import { TypeRegistry } from "./registry";
import {
  transformGetDocs,
  createInlineSchemaReplacement,
  isVirtualDocModuleId,
  parseVirtualDocModuleId,
  toResolvedVirtualDocModuleId,
  transformVueSfcGetDocs,
} from "./transform";
import { normalizePath } from "./utils";

type HotUpdate = {
  filePath: string;
  timestamp: number;
  ids: string[];
};

type CreateRegistryOptions = {
  options: DocgenPluginOptions;
  rootDir: string;
  cacheDir: string | undefined;
};

export const docgenPlugin = (options: DocgenPluginOptions = {}): Plugin => {
  let registry: TypeRegistry | undefined;
  let rootDir = "";
  let cacheDir: string | undefined;
  let command: "build" | "serve" = "serve";
  let watcher: ViteDevServer["watcher"] | undefined;
  let lastHotUpdate: HotUpdate | undefined;
  const watchedOutsideRoot = new Set<string>();

  const disposeRegistry = (): void => {
    registry?.dispose();
    registry = undefined;
    watcher = undefined;
    watchedOutsideRoot.clear();
    lastHotUpdate = undefined;
  };

  /* Hooks that run before buildStart get a lazily created registry. */
  const getRegistry = (): TypeRegistry => {
    registry ??= createRegistry({
      options,
      rootDir,
      cacheDir,
    });

    return registry;
  };

  const isInsideRoot = (path: string): boolean => {
    return `${path}/`.startsWith(`${normalizePath(rootDir)}/`);
  };

  /*
   * The dev server watches its root, and adding a path again makes the watcher scan it again, which
   * can miss a file created meanwhile.
   */
  const watchOutsideRoot = (path: string): void => {
    if (watcher && !isInsideRoot(path) && !watchedOutsideRoot.has(path)) {
      watchedOutsideRoot.add(path);
      watcher.add(path);
    }
  };

  /* Vite calls hotUpdate once per environment for the same file event; refresh core only once. */
  const affectedModuleIds = (filePath: string, timestamp: number): string[] => {
    const normalizedFile = normalizePath(filePath);

    if (lastHotUpdate?.filePath === normalizedFile && lastHotUpdate.timestamp === timestamp) {
      return lastHotUpdate.ids;
    }

    const ids = getRegistry().invalidateFile(filePath);

    lastHotUpdate = {
      filePath: normalizedFile,
      timestamp,
      ids,
    };

    return ids;
  };

  return {
    name: PLUGIN.NAME,
    enforce: "pre",
    configResolved(resolved) {
      rootDir = resolved.root;
      command = resolved.command;
      cacheDir = command === "serve" && options.cache !== false ? resolved.cacheDir : undefined;
    },
    configureServer(server) {
      watcher = server.watcher;
      server.httpServer?.once("close", disposeRegistry);
    },
    resolveId(id) {
      return isVirtualDocModuleId(id) ? toResolvedVirtualDocModuleId(id) : null;
    },
    load(id) {
      const request = parseVirtualDocModuleId(id);

      if (!request) {
        return null;
      }

      const activeRegistry = getRegistry();

      if (request.configHash !== activeRegistry.getConfigHash()) {
        throw new Error(
          ErrorMessages.CONFIG_HASH_MISMATCH(request.configHash, activeRegistry.getConfigHash()),
        );
      }

      /*
       * A virtual module consumes its type. An id whose getDocs call was removed stays registered
       * until it is loaded again, which at worst invalidates it once more.
       */
      activeRegistry.registerConsumer({
        consumerModule: id,
        typeName: request.typeName,
        sourceFile: request.sourceFile,
      });

      const schema = activeRegistry.getSchema(request.typeName, request.sourceFile);

      if (!schema) {
        throw new Error(
          ErrorMessages.VIRTUAL_MODULE_NOT_LOADED(request.typeName, request.sourceFile),
        );
      }

      return `export default ${createInlineSchemaReplacement(schema)};`;
    },
    buildStart() {
      /*
       * A `vite build --watch` rebuild keeps the project, which `watchChange` keeps current; any
       * other build starts from a fresh one.
       */
      if (!registry || !this.meta.watchMode) {
        registry?.dispose();
        lastHotUpdate = undefined;
        registry = createRegistry({
          options,
          rootDir,
          cacheDir,
        });
      }

      /* Only the project setup applies to every build; a schema's own diagnostics come with it. */
      const diagnostics = registry
        .getDiagnostics()
        .filter((diagnostic) => diagnostic.code.startsWith("tsconfig-"))
        .map(formatDocgenDiagnostic);

      if (diagnostics.length === 0) {
        return;
      }

      const message = formatMessages(WarningMessages.RESOLVER_DIAGNOSTICS_TITLE, diagnostics);

      if (command === "build") {
        throw new Error(message);
      }

      this.warn(message);
    },
    transform(code, id) {
      const transformKind = getTransformKind(id);

      if (!transformKind || id.includes("node_modules")) {
        return null;
      }

      const activeRegistry = getRegistry();

      activeRegistry.clearConsumer(id);

      if (!code.includes("getDocs")) {
        return null;
      }

      const unresolvedMessages: string[] = [];
      const transformOptions: TransformOptions = {
        compiler: activeRegistry,
        failOnUnresolved: command === "build",
        onUnresolved: (messages: string[]) => {
          unresolvedMessages.push(...messages);
        },
        outputMode: options.outputMode ?? "inline",
      };
      const transform = transformKind === "vue" ? transformVueSfcGetDocs : transformGetDocs;
      const result = transform({
        code,
        id,
        options: transformOptions,
      });

      if (unresolvedMessages.length > 0 && command === "serve") {
        this.warn(
          formatMessages(WarningMessages.UNRESOLVED_CALLS_TITLE(id), [
            ...new Set(unresolvedMessages),
          ]),
        );
      }

      if (!result) {
        return null;
      }

      const addWatchFile = this.addWatchFile;
      const missingParents = new Set<string>();

      for (const dep of new Set(result.deps.map(normalizePath))) {
        /* The dev server already watches its root, and so does any missing path's parent there. */
        if (watcher && isInsideRoot(dep)) {
          continue;
        }

        if (existsSync(dep)) {
          /*
           * The dev server treats a file from `addWatchFile` as an import and reloads the consumer
           * on any change to it, whether its schema changed or not.
           */
          if (watcher) {
            watchOutsideRoot(dep);
          } else if (typeof addWatchFile === "function") {
            addWatchFile.call(this, dep);
          }
        } else {
          missingParents.add(dirname(dep));
        }
      }

      for (let parent of missingParents) {
        while (!existsSync(parent) && dirname(parent) !== parent) {
          parent = dirname(parent);
        }

        watchOutsideRoot(parent);
      }

      return {
        code: result.code,
        map: result.map,
      };
    },
    hotUpdate(ctx) {
      const graph = this.environment.moduleGraph;
      const extraModules: EnvironmentModuleNode[] = [];
      const invalidatedModules = new Set<EnvironmentModuleNode>();

      for (const id of affectedModuleIds(ctx.file, ctx.timestamp)) {
        const mod = graph.getModuleById(id);

        if (mod) {
          graph.invalidateModule(mod, invalidatedModules, ctx.timestamp, true);
          extraModules.push(mod);
        }
      }

      if (extraModules.length > 0) {
        return [...ctx.modules, ...extraModules];
      }
    },
    watchChange(id) {
      /* The dev server reports changes through `hotUpdate`. */
      if (command === "build") {
        registry?.invalidateFile(id);
      }
    },
    buildEnd() {
      if (command === "build" && !this.meta.watchMode) {
        disposeRegistry();
      }
    },
    closeWatcher() {
      if (command === "build") {
        disposeRegistry();
      }
    },
  };
};

const getTransformKind = (id: string): "module" | "vue" | undefined => {
  if (id.includes("?")) {
    return undefined;
  }

  if (id.endsWith(".vue")) {
    return "vue";
  }

  return /\.[jt]sx?$/.test(id) ? "module" : undefined;
};

const formatMessages = (title: string, messages: string[]): string => {
  return [`${PLUGIN.MESSAGE_PREFIX} ${title}`, ...messages.map((message) => `- ${message}`)].join(
    "\n",
  );
};

const createRegistry = (createOptions: CreateRegistryOptions): TypeRegistry => {
  const { options, rootDir, cacheDir } = createOptions;

  const { outputMode: _outputMode, cache: _cache, ...config } = options;

  if (config.tsconfig && !isAbsolute(config.tsconfig)) {
    config.tsconfig = resolvePath(rootDir, config.tsconfig);
  }

  return new TypeRegistry({
    config: resolveConfig(config),
    rootDir,
    cacheDir,
  });
};

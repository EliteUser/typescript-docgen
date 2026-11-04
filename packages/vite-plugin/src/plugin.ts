import type { DocgenConfig, DocgenProjectBuildMode } from "@synthfall/oxc-ts-docgen";
import type { EnvironmentModuleNode, ModuleNode, Plugin, ViteDevServer } from "vite";

import { formatDocgenDiagnostic, resolveConfig } from "@synthfall/oxc-ts-docgen";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve as resolvePath } from "node:path";

import type { TransformOptions } from "./transform/transform";

import { TypeRegistry } from "./registry/type-registry";
import { transformGetDocs } from "./transform/transform";
import { createInlineSchemaReplacement } from "./transform/transform-writer";
import { transformVueSfcGetDocs } from "./transform/vue-sfc-transform";
import { normalizePath } from "./utils/path-utils";
export type DocgenPluginOptions = Partial<DocgenConfig> & {
  /**
   * Startup indexing and eager schema build policy for the Vite registry.
   */
  buildMode?: DocgenProjectBuildMode;
  /**
   * Emits schema inline or through Vite virtual modules.
   */
  outputMode?: "inline" | "virtual";
};
export const docgenPlugin = (options: DocgenPluginOptions = {}): Plugin => {
  let registry: TypeRegistry | undefined;
  let rootDir = "";
  let command: "build" | "serve" = "serve";
  let watcher: ViteDevServer["watcher"] | undefined;
  let lastHotUpdate: { filePath: string; timestamp: number; ids: string[] } | undefined;
  const consumerToVirtualModules = new Map<string, Set<string>>();
  const disposeRegistry = () => {
    registry?.dispose();
    registry = undefined;
    watcher = undefined;
    lastHotUpdate = undefined;
  };
  const getRegistry = () => {
    if (!registry) {
      registry = createRegistry(options, rootDir);
    }
    return registry;
  };
  const affectedModuleIds = (filePath: string, timestamp?: number): string[] => {
    const normalizedFile = normalizePath(filePath);
    if (
      timestamp !== undefined &&
      lastHotUpdate?.filePath === normalizedFile &&
      lastHotUpdate.timestamp === timestamp
    ) {
      return lastHotUpdate.ids;
    }
    const ids: string[] = [];
    for (const consumerId of getRegistry().invalidateFile(filePath)) {
      ids.push(...(consumerToVirtualModules.get(normalizePath(consumerId)) ?? []), consumerId);
    }
    if (timestamp !== undefined) {
      lastHotUpdate = { filePath: normalizedFile, timestamp, ids };
    }
    return ids;
  };
  return {
    name: "oxc-ts-docgen",
    enforce: "pre",
    configResolved(resolved) {
      rootDir = resolved.root;
      command = resolved.command;
      lastHotUpdate = undefined;
      registry = createRegistry(options, rootDir);
    },
    configureServer(server) {
      watcher = server.watcher;
      server.httpServer?.once("close", disposeRegistry);
    },
    resolveId(id) {
      if (isVirtualDocModuleId(id)) {
        return toResolvedVirtualDocModuleId(id);
      }

      return null;
    },
    load(id) {
      const request = parseVirtualDocModuleId(id);
      if (!request) {
        return null;
      }

      const activeRegistry = getRegistry();
      if (request.configHash !== activeRegistry.getConfigHash()) {
        throw new Error(
          `@synthfall/oxc-ts-docgen-vite virtual schema module config hash ${request.configHash} does not match active config ${activeRegistry.getConfigHash()}.`,
        );
      }
      const schema = activeRegistry.getSchema(request.typeName, request.sourceFile);
      if (!schema) {
        throw new Error(
          `@synthfall/oxc-ts-docgen-vite could not load virtual schema module for ${request.typeName} from ${request.sourceFile}.`,
        );
      }
      return `export default ${createInlineSchemaReplacement(schema)};`;
    },
    buildStart() {
      const activeRegistry = getRegistry();
      activeRegistry.initialize(rootDir);
      const diagnostics = formatResolverDiagnostics(activeRegistry);
      if (diagnostics.length === 0) {
        return;
      }

      const message = [
        "@synthfall/oxc-ts-docgen-vite resolver diagnostics:",
        ...diagnostics.map((diagnostic) => `- ${diagnostic}`),
      ].join("\n");
      if (command === "build") {
        throw new Error(message);
      }

      this.warn(message);
    },
    transform(code, id) {
      const transformKind = getTransformKind(id);
      if (!transformKind) {
        return null;
      }

      if (id.includes("node_modules")) {
        return null;
      }

      const activeRegistry = getRegistry();
      activeRegistry.clearConsumer(id);
      consumerToVirtualModules.delete(normalizePath(id));
      const unresolvedMessages: string[] = [];
      const transformOptions: TransformOptions = {
        compiler: activeRegistry,
        failOnUnresolved: command === "build",
        onUnresolved: (messages: string[]) => unresolvedMessages.push(...messages),
        outputMode: options.outputMode ?? "inline",
        createVirtualModuleId: (request) => {
          const { sourceFile, typeName } = request;

          return createVirtualDocModuleId({
            sourceFile,
            typeName,
            configHash: activeRegistry.getConfigHash(),
          });
        },
      };
      const result =
        transformKind === "vue"
          ? transformVueSfcGetDocs({
              code,
              id,
              options: transformOptions,
            })
          : transformGetDocs({
              code,
              id,
              options: transformOptions,
            });
      if (unresolvedMessages.length > 0 && command === "serve") {
        this.warn(
          [
            `@synthfall/oxc-ts-docgen-vite left unresolved getDocs() calls in ${id}.`,
            ...[...new Set(unresolvedMessages)].map((message) => `- ${message}`),
          ].join("\n"),
        );
      }
      if (!result) {
        return null;
      }

      const addWatchFile = this.addWatchFile;
      const missingParents = new Set<string>();
      for (const dep of new Set(result.deps.map(normalizePath))) {
        if (existsSync(dep)) {
          if (typeof addWatchFile === "function") {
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
        watcher?.add(parent);
      }

      if (result.virtualModules.length > 0) {
        consumerToVirtualModules.set(
          normalizePath(id),
          new Set(result.virtualModules.map(toResolvedVirtualDocModuleId)),
        );
      }
      return {
        code: result.code,
        map: result.map,
      };
    },
    handleHotUpdate(ctx) {
      const extraModules: ModuleNode[] = [];
      const invalidatedModules = new Set<ModuleNode>();
      for (const id of affectedModuleIds(ctx.file)) {
        const mod = ctx.server.moduleGraph.getModuleById(id);
        if (mod) {
          ctx.server.moduleGraph.invalidateModule(mod, invalidatedModules, ctx.timestamp, true);
          extraModules.push(mod);
        }
      }
      if (extraModules.length > 0) {
        return [...(ctx.modules ?? []), ...extraModules];
      }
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
    buildEnd() {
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

  return id.match(/\.[jt]sx?$/) ? "module" : undefined;
};
const formatResolverDiagnostics = (registry: TypeRegistry): string[] => {
  return registry
    .getDiagnostics()
    .filter((diagnostic) => diagnostic.code !== "module-resolution-failed")
    .map(formatDocgenDiagnostic);
};

const resolvePluginOptions = (
  options: DocgenPluginOptions,
  rootDir: string,
): Partial<DocgenConfig> => {
  const { buildMode: _buildMode, outputMode: _outputMode, ...configOptions } = options;
  if (!configOptions.tsconfig || isAbsolute(configOptions.tsconfig)) {
    return configOptions;
  }

  return { ...configOptions, tsconfig: resolvePath(rootDir, configOptions.tsconfig) };
};
const createRegistry = (options: DocgenPluginOptions, rootDir: string): TypeRegistry => {
  return new TypeRegistry(resolveConfig(resolvePluginOptions(options, rootDir)), {
    buildMode: options.buildMode ?? "indexOnly",
  });
};
const VIRTUAL_DOC_MODULE_PREFIX = "virtual:oxc-ts-docgen/schema";
const RESOLVED_VIRTUAL_DOC_MODULE_PREFIX = `\0${VIRTUAL_DOC_MODULE_PREFIX}`;
type CreateVirtualDocModuleIdOptions = {
  sourceFile: string;
  typeName: string;
  configHash: string;
};
const createVirtualDocModuleId = (options: CreateVirtualDocModuleIdOptions): string => {
  const { sourceFile, typeName, configHash } = options;
  const params = new URLSearchParams({
    config: configHash,
    source: sourceFile,
    type: typeName,
  });
  return `${VIRTUAL_DOC_MODULE_PREFIX}?${params.toString()}`;
};
const isVirtualDocModuleId = (id: string): boolean => {
  return id.startsWith(`${VIRTUAL_DOC_MODULE_PREFIX}?`);
};
const toResolvedVirtualDocModuleId = (id: string): string => {
  if (id.startsWith("\0")) {
    return id;
  }

  return `\0${id}`;
};
const parseVirtualDocModuleId = (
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

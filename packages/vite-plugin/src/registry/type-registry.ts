import type {
  DocSchema,
  DocgenConfig,
  DocgenProjectBuildResult,
  DocgenProjectDiagnostic,
  DocgenProjectImportedType,
  DocgenProjectResolveImportedTypeOptions,
} from "@synthfall/typescript-docgen";

import { DocgenProject } from "@synthfall/typescript-docgen";
import { isAbsolute, relative } from "node:path";

import { ConsumerGraph } from "../graph";
import { normalizePath } from "../utils";

type TypeRegistryOptions = {
  config: DocgenConfig;
  rootDir: string;
  cacheDir?: string;
};

type RegisterConsumerOptions = {
  consumerModule: string;
  typeName: string;
  sourceFile: string;
};

/**
 * Vite-only: one `DocgenProject` plus the Vite modules that consume its types and files. Standalone
 * `generateDocs` / CLI do not use this.
 */
export class TypeRegistry {
  private readonly consumers = new ConsumerGraph();
  private readonly project: DocgenProject;
  private readonly rootDir: string;

  constructor(options: TypeRegistryOptions) {
    const { config, rootDir, cacheDir } = options;

    this.rootDir = rootDir;
    this.project = new DocgenProject({
      config,
      cacheDir,
    });
  }
  getConfigHash(): string {
    return this.project.getConfigHash();
  }
  getDiagnostics(): DocgenProjectDiagnostic[] {
    return this.project.getDiagnostics();
  }
  dispose(): void {
    this.project.dispose();
  }
  /**
   * Refreshes `filePath` in core and returns every consumer module id affected by the change.
   */
  invalidateFile(filePath: string): string[] {
    const normalizedFile = normalizePath(filePath);
    const refresh = this.project.refreshFile(normalizedFile);
    const consumers = new Set(refresh.kind === "config" ? this.consumers.getConsumerModules() : []);

    for (const consumer of this.consumers.getFileConsumers(normalizedFile)) {
      consumers.add(consumer);
    }

    for (const key of refresh.affectedKeys) {
      for (const consumer of this.consumers.getTypeConsumers(key)) {
        consumers.add(consumer);
      }
    }

    return [...consumers];
  }
  /**
   * The schema as the client gets it.
   */
  getSchema(typeName: string, sourceFile: string): DocSchema | undefined {
    const schema = this.getSchemaBuildResult(typeName, sourceFile)?.schema;

    return schema && this.toClientSchema(schema);
  }
  getSchemaBuildResult(typeName: string, sourceFile: string): DocgenProjectBuildResult | undefined {
    return this.project.getSchemaBuildResult({
      sourceFile,
      typeName,
    });
  }
  /**
   * A copy of a schema from core's cache with source paths relative to the Vite root.
   */
  toClientSchema(schema: DocSchema): DocSchema {
    return toClientNode(schema, this.rootDir) as DocSchema;
  }
  resolveImportedType(options: DocgenProjectResolveImportedTypeOptions): DocgenProjectImportedType {
    return this.project.resolveImportedType(options);
  }
  registerConsumer(options: RegisterConsumerOptions): void {
    const { consumerModule, typeName, sourceFile } = options;

    this.consumers.registerTypeConsumer(
      consumerModule,
      this.project.getTypeKey({
        filePath: sourceFile,
        typeName,
      }),
    );
  }
  registerConsumerModule(consumerModule: string): void {
    this.consumers.registerConsumer(consumerModule);
  }
  registerFileDependency(consumerModule: string, sourceFile: string): void {
    this.consumers.registerFileConsumer(consumerModule, sourceFile);
  }
  clearConsumer(consumerModule: string): void {
    this.consumers.clearConsumer(consumerModule);
  }
}

/**
 * Tag values belong to the user and stay as they are. Everywhere else in a schema `filePath` is a
 * source path.
 */
const toClientNode = (node: unknown, rootDir: string): unknown => {
  if (Array.isArray(node)) {
    return node.map((item) => toClientNode(item, rootDir));
  }

  if (typeof node !== "object" || node === null) {
    return node;
  }

  const entries: [string, unknown][] = Object.entries(node);
  const copy: Record<string, unknown> = {};

  for (const [key, value] of entries) {
    if (key === "tags") {
      copy[key] = value;
    } else if (key === "filePath" && typeof value === "string" && isAbsolute(value)) {
      copy[key] = normalizePath(relative(rootDir, value));
    } else {
      copy[key] = toClientNode(value, rootDir);
    }
  }

  return copy;
};

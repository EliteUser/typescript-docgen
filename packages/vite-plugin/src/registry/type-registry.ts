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
  getSchema(typeName: string, sourceFile: string): DocSchema | undefined {
    return this.getSchemaBuildResult(typeName, sourceFile)?.schema;
  }
  /**
   * The build result with the schema as the client gets it: source paths are relative to the Vite
   * root. Dependencies and diagnostics keep absolute paths.
   */
  getSchemaBuildResult(typeName: string, sourceFile: string): DocgenProjectBuildResult | undefined {
    const result = this.project.getSchemaBuildResult({
      sourceFile,
      typeName,
    });

    if (!result?.schema) {
      return result;
    }

    return {
      ...result,
      schema: toClientSchema(result.schema, this.rootDir),
    };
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
 * Copies the schema, which core keeps in its cache, with paths that do not depend on the machine.
 */
const toClientSchema = (schema: DocSchema, rootDir: string): DocSchema => {
  const json = JSON.stringify(schema, (key, value: unknown) => {
    return key === "filePath" && typeof value === "string" && isAbsolute(value)
      ? normalizePath(relative(rootDir, value))
      : value;
  });

  return JSON.parse(json) as DocSchema;
};

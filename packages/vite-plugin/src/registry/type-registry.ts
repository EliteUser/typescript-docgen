import type {
  DocSchema,
  DocgenConfig,
  DocgenProjectBuildMode,
  DocgenProjectBuildResult,
  DocgenProjectDiagnostic,
  DocgenProjectImportedType,
  DocgenProjectResolveImportedTypeOptions,
} from "@synthfall/oxc-ts-docgen";

import { DocgenProject } from "@synthfall/oxc-ts-docgen";

import { ConsumerGraph } from "../graph/consumer-graph";
import { normalizePath } from "../utils/path-utils";

/**
 * Vite-only: one `DocgenProject` plus the Vite modules that consume its types and files. Standalone
 * `generateDocs` / CLI do not use this.
 */
export class TypeRegistry {
  private readonly consumers = new ConsumerGraph();
  private readonly project: DocgenProject;

  constructor(config: DocgenConfig, options: { buildMode?: DocgenProjectBuildMode } = {}) {
    this.project = new DocgenProject({ config, buildMode: options.buildMode });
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
  initialize(rootDir: string): void {
    this.project.initialize(rootDir);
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
  getSchemaBuildResult(typeName: string, sourceFile: string): DocgenProjectBuildResult | undefined {
    return this.project.getSchemaBuildResult({ sourceFile, typeName });
  }
  resolveImportedType(options: DocgenProjectResolveImportedTypeOptions): DocgenProjectImportedType {
    return this.project.resolveImportedType(options);
  }
  registerConsumer(options: {
    consumerModule: string;
    typeName: string;
    sourceFile: string;
  }): void {
    const { consumerModule, typeName, sourceFile } = options;
    this.consumers.registerTypeConsumer(
      consumerModule,
      this.project.getTypeKey({ filePath: sourceFile, typeName }),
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

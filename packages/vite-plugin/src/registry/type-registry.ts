import type {
  DocSchema,
  DocgenConfig,
  DocgenProjectBuildMode,
  DocgenProjectBuildResult,
  DocgenProjectDiagnostic,
} from "@synthfall/oxc-ts-docgen";

import { DocgenProject } from "@synthfall/oxc-ts-docgen";

import { ConsumerGraph } from "../graph/consumer-graph";
import { normalizePath } from "../utils/path-utils";
export type TypeRegistryOptions = {
  /**
   * Startup indexing and eager schema build policy.
   */
  buildMode?: DocgenProjectBuildMode;
};
export type RegisterConsumerOptions = {
  /**
   * Consumer module file that contains a compile-time `getDocs()` call.
   */
  consumerModule: string;
  /**
   * Requested type name consumed by the module.
   */
  typeName: string;
  /**
   * Source file where the requested type is declared.
   */
  sourceFile: string;
};
type TypeRegistryTypeKeyOptions = {
  /**
   * Source file where the requested type is declared.
   */
  sourceFile: string;
  /**
   * Requested type name.
   */
  typeName: string;
};
/**
 * Vite-only: pre-built index of project types for fast `getDocs()` transforms, incremental
 * rebuilds, and HMR. Standalone `generateDocs` / CLI do not use this.
 */
export class TypeRegistry {
  private consumers = new ConsumerGraph();
  private project: DocgenProject;
  private readonly config: DocgenConfig;
  private readonly buildMode: DocgenProjectBuildMode;
  constructor(config: DocgenConfig, options: TypeRegistryOptions = {}) {
    this.config = config;
    this.buildMode = options.buildMode ?? "eagerAll";
    this.project = this.createProject();
  }
  getConfigHash(): string {
    return this.project.getConfigHash();
  }
  getIndexedTypeCount(): number {
    return this.project.getIndexedTypeCount();
  }
  getBuiltEntryCount(): number {
    return this.project.getBuiltEntryCount();
  }
  getDiagnostics(): DocgenProjectDiagnostic[] {
    return this.project.getDiagnostics();
  }
  dispose(): void {
    this.project.dispose();
  }
  initialize(rootDir: string): void {
    this.reset();
    this.project.initialize(rootDir);
  }
  invalidateFile(filePath: string): string[] {
    const nPath = normalizePath(filePath);
    const refresh = this.project.refreshFile(nPath);
    const consumers = new Set<string>();
    if (refresh.kind === "config") {
      for (const consumer of this.consumers.getConsumerModules()) {
        consumers.add(consumer);
      }
    }
    for (const c of this.consumers.getFileConsumers(nPath)) {
      consumers.add(c);
    }
    for (const k of refresh.affectedKeys) {
      for (const c of this.consumers.getTypeConsumers(k)) {
        consumers.add(c);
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
  resolveImportedTypeSource(
    options: Parameters<DocgenProject["resolveImportedTypeSource"]>[0],
  ): ReturnType<DocgenProject["resolveImportedTypeSource"]> {
    return this.project.resolveImportedTypeSource(options);
  }
  resolveImportedTypeDependencies(
    options: Parameters<DocgenProject["resolveImportedTypeDependencies"]>[0],
  ): ReturnType<DocgenProject["resolveImportedTypeDependencies"]> {
    return this.project.resolveImportedTypeDependencies(options);
  }
  resolveImportPath(
    options: Parameters<DocgenProject["resolveImportPath"]>[0],
  ): ReturnType<DocgenProject["resolveImportPath"]> {
    return this.project.resolveImportPath(options);
  }
  registerConsumer(options: RegisterConsumerOptions): void {
    const { consumerModule, typeName, sourceFile } = options;
    const k = this.typeKey({ sourceFile, typeName });
    this.consumers.registerTypeConsumer(consumerModule, k);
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
  private typeKey(options: TypeRegistryTypeKeyOptions): string {
    const { sourceFile, typeName } = options;
    return this.project.getTypeKey({ filePath: sourceFile, typeName });
  }
  private reset(): void {
    this.project.dispose();
    this.consumers.clear();
    this.project = this.createProject();
  }
  private createProject(): DocgenProject {
    return new DocgenProject({
      config: this.config,
      buildMode: this.buildMode,
    });
  }
}

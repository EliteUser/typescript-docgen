import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../utils/diagnostics";

import {
  createSemanticProjectCache,
  getSemanticProjectSelection,
  TypeScriptSemanticService,
} from "../semantic/semantic-service";

/**
 * The TypeScript projects of one configuration, chosen per file.
 */
export class TypeResolver {
  private semanticServices = new Map<string, TypeScriptSemanticService>();
  private semanticProjects = createSemanticProjectCache();
  readonly config: DocgenConfig;
  constructor(config: DocgenConfig) {
    this.config = config;
    this.loadConfiguredProject();
  }
  /**
   * A configured tsconfig reports its problems without waiting for the first schema.
   */
  private loadConfiguredProject(): void {
    if (this.config.tsconfig) {
      this.getProjectSemanticService();
    }
  }
  getDiagnostics(): ResolverDiagnostic[] {
    return [...this.semanticServices.values()].flatMap((service) => service.getDiagnostics());
  }
  /**
   * Returns whether the change can reach schemas no dependency leads to.
   */
  invalidateFile(filePath: string): boolean {
    return [...this.semanticServices.values()]
      .map((service) => service.invalidateFile(filePath))
      .some(Boolean);
  }
  reloadProjectConfig(): void {
    this.dispose();
    this.semanticProjects = createSemanticProjectCache();
    this.loadConfiguredProject();
  }
  /**
   * Diagnostics describing the TypeScript project setup, which apply to every build.
   */
  getSetupDiagnostics(): ResolverDiagnostic[] {
    return this.getDiagnostics().filter((diagnostic) => diagnostic.code.startsWith("tsconfig-"));
  }
  dispose(): void {
    for (const service of this.semanticServices.values()) {
      service.dispose();
    }
    this.semanticServices.clear();
  }
  /**
   * The service of the project owning `filePath`, without making the file part of its program. A
   * consumer asking for an import may not be TypeScript at all.
   */
  getProjectSemanticService(filePath?: string): TypeScriptSemanticService {
    const selection = this.selectSemanticProject(filePath);
    const existing = this.semanticServices.get(selection.key);
    if (existing) {
      return existing;
    }
    const service = new TypeScriptSemanticService({
      currentDirectory: selection.currentDirectory,
      project: selection.project,
    });
    this.semanticServices.set(selection.key, service);
    return service;
  }
  isProjectConfigFile(filePath: string): boolean {
    return [...this.semanticProjects.projects.values()].some((project) =>
      project.configFiles.includes(filePath),
    );
  }
  getProjectConfigDependencies(filePath?: string): string[] {
    return this.selectSemanticProject(filePath).configFiles;
  }
  private selectSemanticProject(filePath?: string) {
    return getSemanticProjectSelection({
      config: this.config,
      cache: this.semanticProjects,
      filePath,
    });
  }
}

import type { DocgenConfig } from "../config";
import type { WildcardDirectory } from "../semantic";
import type { ResolverDiagnostic } from "../utils";

import {
  createSemanticProjectCache,
  getSemanticProjectSelection,
  TypeScriptSemanticService,
} from "../semantic";

const isSetupDiagnostic = (diagnostic: ResolverDiagnostic): boolean => {
  return diagnostic.code.startsWith("tsconfig-");
};

/**
 * The TypeScript projects of one configuration, chosen per file.
 */
export class TypeResolver {
  private semanticServices = new Map<string, TypeScriptSemanticService>();
  private semanticProjects = createSemanticProjectCache();
  readonly config: DocgenConfig;
  constructor(config: DocgenConfig) {
    this.config = config;
  }
  /**
   * Loads a configured tsconfig on first use, so that its problems are reported without waiting for
   * the first schema while a project nobody asks about never loads TypeScript. Without
   * `loadConfigured`, reports only the projects already loaded.
   */
  getDiagnostics(loadConfigured = true): ResolverDiagnostic[] {
    if (loadConfigured && this.config.tsconfig) {
      this.getProjectSemanticService();
    }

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
  }
  /**
   * Diagnostics describing the TypeScript project setup, which apply to every build.
   */
  getSetupDiagnostics(loadConfigured = true): ResolverDiagnostic[] {
    return this.getDiagnostics(loadConfigured).filter(isSetupDiagnostic);
  }
  /**
   * Setup diagnostics of the project owning `filePath` and of the configured tsconfig that led to
   * it. Another project's broken tsconfig must not reach its schemas.
   */
  getFileSetupDiagnostics(filePath: string): ResolverDiagnostic[] {
    const services = new Set([this.getProjectSemanticService(filePath)]);

    if (this.config.tsconfig) {
      services.add(this.getProjectSemanticService());
    }

    return [...services].flatMap((service) => service.getDiagnostics()).filter(isSetupDiagnostic);
  }
  /**
   * Configuration files of the projects read so far.
   */
  getConfigFiles(): string[] {
    return [...new Set([...this.semanticProjects.projects.values()].flatMap((p) => p.configFiles))];
  }
  /**
   * Directories where a new file joins one of the projects read so far.
   */
  getWildcardDirectories(): WildcardDirectory[] {
    return [...this.semanticProjects.projects.values()].flatMap((p) => p.wildcardDirectories);
  }
  /**
   * Project files declaring ambient types in the programs built so far.
   */
  getAmbientFiles(): string[] {
    return [...new Set([...this.semanticServices.values()].flatMap((s) => s.getAmbientFiles()))];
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
    return this.getConfigFiles().includes(filePath);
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

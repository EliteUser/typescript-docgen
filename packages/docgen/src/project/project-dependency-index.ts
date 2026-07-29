import type { DocSchemaDependencyRecord } from "../graph/dependency-record-types";

import { DependencyGraph } from "../graph/dependency-graph";
import { normalizePath } from "../utils/path-utils";

type TrackProjectBuildOptions = {
  key: string;
  dependencyRecords: DocSchemaDependencyRecord[];
  createTypeKey: (filePath: string, typeName: string) => string;
};

export class ProjectDependencyIndex {
  private readonly fileDependencies = new DependencyGraph();
  private readonly typeDependencies = new DependencyGraph();
  private readonly configDependencies = new DependencyGraph();
  private readonly recoveryDependencies = new DependencyGraph();
  private readonly fileRecoveryDependencies = new DependencyGraph();
  private readonly configuredFiles = new Set<string>();

  trackBuild(options: TrackProjectBuildOptions): void {
    const { key, dependencyRecords, createTypeKey } = options;
    const files = new Set<string>();
    const types = new Set<string>();
    const configFiles = new Set<string>();

    for (const record of dependencyRecords) {
      files.add(record.filePath);
      if (record.kind === "projectConfig") {
        configFiles.add(record.filePath);
      }
      if (isTypeDependency(record) && record.targetName) {
        types.add(createTypeKey(record.filePath, record.targetName));
      }
    }

    this.fileDependencies.addDependencies(key, files);
    this.typeDependencies.addDependencies(key, types);
    this.configDependencies.addDependencies(key, configFiles);
  }

  collectAffected(filePath: string, seedKeys: Iterable<string> = []): string[] {
    const seeds = new Set([
      ...seedKeys,
      ...this.fileDependencies.getDependents(normalizePath(filePath)),
      ...this.fileRecoveryDependencies.getDependents(normalizePath(filePath)),
    ]);
    const recoveryAffected = this.recoveryDependencies.collectAffected(seeds);
    return this.typeDependencies.collectAffected(recoveryAffected);
  }

  clearKey(key: string): void {
    this.fileDependencies.clearDependent(key);
    this.typeDependencies.clearDependent(key);
    this.configDependencies.clearDependent(key);
    this.recoveryDependencies.clearDependent(key);
    this.fileRecoveryDependencies.clearDependent(key);
  }

  addRecoveryDependencies(sourceKeys: Iterable<string>, dependentKeys: Iterable<string>): void {
    const dependents = [...dependentKeys];
    for (const sourceKey of sourceKeys) {
      for (const dependentKey of dependents) {
        if (sourceKey !== dependentKey) {
          this.recoveryDependencies.addDependency(sourceKey, dependentKey);
        }
      }
    }
  }

  clearRecoveredTypes(typeKeys: Iterable<string>): void {
    for (const typeKey of typeKeys) {
      this.recoveryDependencies.clearSource(typeKey);
    }
  }

  replaceFileRecoveryDependencies(filePath: string, dependentKeys: Iterable<string>): void {
    this.fileRecoveryDependencies.clearSource(filePath);
    const activeDependents = this.fileDependencies.getDependents(filePath);
    for (const dependentKey of dependentKeys) {
      if (!activeDependents.has(dependentKey)) {
        this.fileRecoveryDependencies.addDependency(filePath, dependentKey);
      }
    }
  }

  addConfigFile(filePath: string): void {
    this.configuredFiles.add(normalizePath(filePath));
  }

  isConfigFile(filePath: string): boolean {
    const normalized = normalizePath(filePath);
    return (
      this.configuredFiles.has(normalized) || this.configDependencies.isTrackedSource(normalized)
    );
  }

  clear(): void {
    this.fileDependencies.clear();
    this.typeDependencies.clear();
    this.configDependencies.clear();
    this.recoveryDependencies.clear();
    this.fileRecoveryDependencies.clear();
    this.configuredFiles.clear();
  }
}

const isTypeDependency = (
  record: DocSchemaDependencyRecord,
): record is DocSchemaDependencyRecord & {
  kind: "referenceTarget" | "heritageReference" | "staticReference";
} =>
  record.kind === "referenceTarget" ||
  record.kind === "heritageReference" ||
  record.kind === "staticReference";

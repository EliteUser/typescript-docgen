import { normalizePath } from "../utils/path-utils";

/**
 * Which schemas each file leads to, as recorded by their latest builds.
 */
export class ProjectDependencyIndex {
  private readonly keysByFile = new Map<string, Set<string>>();
  private readonly filesByKey = new Map<string, Set<string>>();
  private readonly configFiles = new Set<string>();

  trackBuild(key: string, files: readonly string[]): void {
    this.clearKey(key);
    const normalized = new Set(files.map(normalizePath));
    this.filesByKey.set(key, normalized);
    for (const file of normalized) {
      const keys = this.keysByFile.get(file) ?? new Set<string>();
      keys.add(key);
      this.keysByFile.set(file, keys);
    }
  }

  getDependents(filePath: string): Set<string> {
    return new Set(this.keysByFile.get(normalizePath(filePath)));
  }

  clearKey(key: string): void {
    for (const file of this.filesByKey.get(key) ?? []) {
      const keys = this.keysByFile.get(file);
      keys?.delete(key);
      if (keys?.size === 0) {
        this.keysByFile.delete(file);
      }
    }
    this.filesByKey.delete(key);
  }

  addConfigFile(filePath: string): void {
    this.configFiles.add(normalizePath(filePath));
  }

  isConfigFile(filePath: string): boolean {
    return this.configFiles.has(normalizePath(filePath));
  }

  clear(): void {
    this.keysByFile.clear();
    this.filesByKey.clear();
    this.configFiles.clear();
  }
}

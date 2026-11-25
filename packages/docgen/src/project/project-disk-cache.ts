import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DocgenConfig } from "../public/config";
import type { TypeResolver } from "../resolver/resolver";
import type { SemanticExportedType } from "../semantic/semantic-exports";
import type { WildcardDirectory } from "../semantic/semantic-service";
import type { DocgenProjectBuildResult, SchemaTarget } from "./project-schema-cache";

import { stableSerialize } from "../public/config";
import { getTypeScriptVersion } from "../semantic/semantic-service";
import { isScriptFile, normalizePath } from "../utils/path-utils";
import { findNearestFile } from "../utils/tsconfig";

const FORMAT_VERSION = 1;
const LOCKFILES = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"];
const WRITE_DELAY_MS = 1000;

/**
 * What a file looked like, or `null` for a file that must stay missing.
 */
type Fingerprint = { size: number; mtimeMs: number; hash: string } | null;
type StoredSchema = { target: SchemaTarget; result: DocgenProjectBuildResult };
/**
 * A resolved import with every file that can change the answer, the configuration included.
 */
export type ImportRecord = {
  fromFile: string;
  result: SemanticExportedType;
  dependencies: string[];
};
type CacheFile = {
  identity: string;
  lockfile: string;
  configFiles: string[];
  ambientFiles: string[];
  files: Record<string, Fingerprint>;
  wildcardDirectories: WildcardDirectory[];
  /**
   * Size and time of every script in `wildcardDirectories`, to find the ones changed or added.
   */
  walked: Record<string, [number, number]>;
  schemas: StoredSchema[];
  imports: [string, ImportRecord][];
};

/**
 * Successful schema builds and resolved imports kept on disk between runs, so that what depends
 * only on unchanged files is served without loading TypeScript. A record is restored only when its
 * dependencies are unchanged; a changed lockfile, configuration or file declaring ambient types
 * discards all of them. Without a lockfile, or with a broken project setup, nothing is written.
 */
export class ProjectDiskCache {
  private readonly file: string;
  private readonly identity: string;
  private readonly lockfile: string | undefined;
  private readonly config: DocgenConfig;
  private readonly resolver: TypeResolver;
  /**
   * Current fingerprints: validated on load or taken right after a build used the file.
   */
  private readonly fingerprints = new Map<string, Fingerprint>();
  private readonly schemas = new Map<string, StoredSchema>();
  private readonly imports = new Map<string, ImportRecord>();
  private configFiles = new Set<string>();
  private ambientFiles = new Set<string>();
  private wildcardDirectories: WildcardDirectory[] = [];
  private setupRestored = false;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: { cacheDir: string; config: DocgenConfig; resolver: TypeResolver }) {
    const { cacheDir, config, resolver } = options;
    const serializedConfig = stableSerialize(config);
    this.config = config;
    this.resolver = resolver;
    this.file = join(
      cacheDir,
      "typescript-docgen",
      `${sha256(`${process.cwd()}\0${serializedConfig}`)}.json`,
    );
    this.identity = sha256(
      JSON.stringify([
        FORMAT_VERSION,
        getTypeScriptVersion(),
        getCoreFingerprint(),
        process.cwd(),
        serializedConfig,
      ]),
    );
    this.lockfile = findNearestFile(cacheDir, LOCKFILES);
    try {
      this.restore(JSON.parse(readFileSync(this.file, "utf8")) as CacheFile);
    } catch {
      // A missing, broken or foreign file restores nothing and is overwritten on the next write.
      this.reset();
    }
  }

  /**
   * Whether the stored project setup is unchanged. It was valid when written, so the configured
   * tsconfig need not be loaded to report its problems.
   */
  isSetupRestored(): boolean {
    return this.setupRestored;
  }

  get(key: string): StoredSchema | undefined {
    return this.schemas.get(key);
  }

  recordBuild(key: string, target: SchemaTarget, result: DocgenProjectBuildResult): void {
    if (result.schema) {
      for (const path of result.dependencies) this.fingerprint(path);
      this.schemas.set(key, { target, result });
    } else if (!this.schemas.delete(key)) {
      return;
    }
    this.schedule();
  }

  getImport(key: string): ImportRecord | undefined {
    return this.imports.get(key);
  }

  recordImport(key: string, record: ImportRecord): void {
    for (const path of record.dependencies) this.fingerprint(path);
    this.imports.set(key, record);
    this.schedule();
  }

  /**
   * The lockfile counts as configuration: installing packages changes files nobody watches, which
   * TypeScript has to read again before anything built from them is kept.
   */
  isConfigFile(filePath: string): boolean {
    return filePath === this.lockfile || this.configFiles.has(filePath);
  }

  /**
   * Whether a changed file may declare ambient types without TypeScript having seen it: a known
   * one, or a script that joins a project and reads like one.
   */
  mayDeclareAmbientTypes(filePath: string): boolean {
    if (this.ambientFiles.has(filePath)) return true;
    const directories = [...this.wildcardDirectories, ...this.resolver.getWildcardDirectories()];
    return (
      isScriptFile(filePath) &&
      directories.some(
        ({ path, recursive }) =>
          filePath.startsWith(`${path}/`) && (recursive || dirname(filePath) === path),
      ) &&
      readsLikeAmbientDeclarations(readText(filePath))
    );
  }

  /**
   * Forgets what a changed file looked like and the records that used it.
   */
  invalidate(filePath: string): void {
    this.fingerprints.delete(filePath);
    for (const [key, schema] of this.schemas) {
      if (schema.result.dependencies.includes(filePath)) {
        this.schemas.delete(key);
        this.schedule();
      }
    }
    for (const [key, record] of this.imports) {
      if (record.dependencies.includes(filePath)) {
        this.imports.delete(key);
        this.schedule();
      }
    }
  }

  /**
   * Drops every record, for a change that can reach any schema.
   */
  clear(): void {
    this.schemas.clear();
    this.imports.clear();
    this.setupRestored = false;
    this.schedule();
  }

  dispose(): void {
    this.flush();
  }

  private restore(stored: CacheFile): void {
    if (!this.lockfile || stored.identity !== this.identity || stored.lockfile !== this.lockfile) {
      return;
    }
    const changed = new Set<string>();
    const isCurrent = (path: string): boolean => {
      if (this.fingerprints.has(path)) return true;
      if (changed.has(path)) return false;
      const fingerprint = revalidate(path, stored.files[path]);
      if (fingerprint === undefined) {
        changed.add(path);
        return false;
      }
      this.fingerprints.set(path, fingerprint);
      // A file touched without a change keeps its record; storing the new time saves hashing it.
      this.dirty ||= fingerprint !== stored.files[path];
      return true;
    };
    // A script changed or added in a project directory can declare what every schema sees.
    const walkUnchanged = (): boolean => {
      for (const [path, [size, mtimeMs]] of walk(stored.wildcardDirectories)) {
        const before = stored.walked[path];
        if (before?.[0] === size && before[1] === mtimeMs) continue;
        if (readsLikeAmbientDeclarations(readText(path))) return false;
      }
      return true;
    };
    if (
      ![this.lockfile, ...stored.configFiles, ...stored.ambientFiles].every(isCurrent) ||
      !walkUnchanged()
    ) {
      this.dirty = true;
      return;
    }
    this.setupRestored = true;
    this.configFiles = new Set(stored.configFiles);
    this.ambientFiles = new Set(stored.ambientFiles);
    this.wildcardDirectories = stored.wildcardDirectories;
    const nearestTsconfigs = new Map<string, string | undefined>();
    // Without a configured tsconfig, a `tsconfig.json` created between a file and the one it used
    // becomes its configuration.
    const isCurrentRecord = (filePath: string, dependencies: string[]): boolean => {
      if (!dependencies.every(isCurrent)) return false;
      if (this.config.tsconfig) return true;
      const directory = dirname(filePath);
      if (!nearestTsconfigs.has(directory)) {
        nearestTsconfigs.set(directory, findNearestFile(directory, ["tsconfig.json"]));
      }
      const nearest = nearestTsconfigs.get(directory);
      return nearest === undefined || dependencies.includes(nearest);
    };
    for (const schema of stored.schemas) {
      if (isCurrentRecord(schema.target.filePath, schema.result.dependencies)) {
        this.schemas.set(schema.result.key, schema);
      } else {
        this.dirty = true;
      }
    }
    for (const [key, record] of stored.imports) {
      if (isCurrentRecord(record.fromFile, record.dependencies)) {
        this.imports.set(key, record);
      } else {
        this.dirty = true;
      }
    }
  }

  private reset(): void {
    this.fingerprints.clear();
    this.schemas.clear();
    this.imports.clear();
    this.configFiles.clear();
    this.ambientFiles.clear();
    this.wildcardDirectories = [];
    this.setupRestored = false;
  }

  private fingerprint(path: string): Fingerprint {
    let fingerprint = this.fingerprints.get(path);
    if (fingerprint === undefined) {
      fingerprint = readFingerprint(path);
      this.fingerprints.set(path, fingerprint);
    }
    return fingerprint;
  }

  private schedule(): void {
    this.dirty = true;
    this.timer ??= setTimeout(() => this.flush(), WRITE_DELAY_MS);
    this.timer.unref();
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Without a restored setup the configured tsconfig is loaded to learn whether it is valid.
    if (
      !this.dirty ||
      !this.lockfile ||
      this.resolver.getSetupDiagnostics(!this.setupRestored).length > 0
    ) {
      return;
    }
    this.dirty = false;
    this.configFiles = new Set([...this.configFiles, ...this.resolver.getConfigFiles()]);
    this.ambientFiles = new Set([...this.ambientFiles, ...this.resolver.getAmbientFiles()]);
    const directories = new Map<string, boolean>();
    for (const { path, recursive } of [
      ...this.wildcardDirectories,
      ...this.resolver.getWildcardDirectories(),
    ]) {
      directories.set(path, recursive || Boolean(directories.get(path)));
    }
    this.wildcardDirectories = [...directories].map(([path, recursive]) => ({ path, recursive }));
    const schemas = [...this.schemas.values()];
    const imports = [...this.imports];
    const paths = new Set([
      this.lockfile,
      ...this.configFiles,
      ...this.ambientFiles,
      ...schemas.flatMap((schema) => schema.result.dependencies),
      ...imports.flatMap(([, record]) => record.dependencies),
    ]);
    const stored: CacheFile = {
      identity: this.identity,
      lockfile: this.lockfile,
      configFiles: [...this.configFiles],
      ambientFiles: [...this.ambientFiles],
      files: Object.fromEntries([...paths].map((path) => [path, this.fingerprint(path)])),
      wildcardDirectories: this.wildcardDirectories,
      walked: Object.fromEntries(walk(this.wildcardDirectories)),
      schemas,
      imports,
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(stored));
      renameSync(temporary, this.file);
    } catch {
      // The cache only saves time; failing to write it changes no result.
    }
  }
}

const sha256 = (input: string | Buffer): string => createHash("sha256").update(input).digest("hex");

const readFingerprint = (path: string): Fingerprint => {
  try {
    const { size, mtimeMs } = statSync(path);
    return { size, mtimeMs, hash: sha256(readFileSync(path)) };
  } catch {
    return null;
  }
};

/**
 * The current fingerprint when the file is unchanged since `stored`, otherwise undefined. Size and
 * time decide alone when they match; otherwise the content does.
 */
const revalidate = (path: string, stored: Fingerprint | undefined): Fingerprint | undefined => {
  if (stored === undefined) return undefined;
  const current = readStat(path);
  if (stored === null || current === undefined) {
    return stored === null && current === undefined ? null : undefined;
  }
  if (current.size !== stored.size) return undefined;
  if (current.mtimeMs === stored.mtimeMs) return stored;
  const fingerprint = readFingerprint(path);
  return fingerprint?.hash === stored.hash ? fingerprint : undefined;
};

const readStat = (path: string): { size: number; mtimeMs: number } | undefined => {
  try {
    const { size, mtimeMs } = statSync(path);
    return { size, mtimeMs };
  } catch {
    return undefined;
  }
};

const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/**
 * Size and time of the scripts in the directories, the way TypeScript lists `include` matches:
 * without `node_modules` and hidden directories.
 */
const walk = (directories: readonly WildcardDirectory[]): Map<string, [number, number]> => {
  const scripts = new Map<string, [number, number]>();
  const visit = (directory: string, recursive: boolean): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (recursive && entry.name !== "node_modules" && !entry.name.startsWith(".")) {
          visit(path, recursive);
        }
      } else if (isScriptFile(entry.name)) {
        const stat = readStat(path);
        if (stat) scripts.set(path, [stat.size, stat.mtimeMs]);
      }
    }
  };
  for (const { path, recursive } of directories) visit(normalizePath(path), recursive);
  return scripts;
};

const MODULE_SYNTAX = /^\s*(?:import|export)\b/m;
const AMBIENT_DECLARATION = /\bdeclare\s+(?:global\b|module\s+["'])/;
/**
 * A text check that errs towards yes where TypeScript's parser would find ambient declarations: a
 * script that is not a module, or one with `declare global` or `declare module "…"`.
 */
const readsLikeAmbientDeclarations = (text: string): boolean =>
  text.trim().length > 0 && (!MODULE_SYNTAX.test(text) || AMBIENT_DECLARATION.test(text));

let coreFingerprint: string | undefined;
/**
 * The package version stays the same across local builds, so the running code identifies itself.
 */
const getCoreFingerprint = (): string =>
  (coreFingerprint ??= sha256(readFileSync(fileURLToPath(import.meta.url))));

import type * as TypeScript from "typescript";

import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import type { DocgenConfig } from "../config";
import type { ResolverDiagnostic } from "../utils";
import type { WildcardDirectory } from "./semantic-service.types";

import {
  errorMessage,
  isExternalPath,
  isScriptFile,
  normalizePath,
  findNearestFile,
  findUnsupportedTsconfigShape,
  isFile,
} from "../utils";
import { declaresAmbientTypes } from "./semantic-dependencies";
import { DiagnosticMessages, SEMANTIC_SERVICE } from "./semantic-service.constants";

type FindOwningTsconfigOptions = {
  start: string;
  file: string;
  cache: SemanticProjectCache;
};

type CheckSyntaxOptions = {
  program: TypeScript.Program;
  sourceFile: TypeScript.SourceFile;
  filePath?: string;
};

type GetSemanticProjectSelectionOptions = {
  config: DocgenConfig;
  cache: SemanticProjectCache;
  filePath?: string;
};

type TypeScriptSemanticServiceOptions = {
  currentDirectory: string;
  project: ProjectConfig;
};

type FormatTsDiagnosticOptions = {
  ts: typeof TypeScript;
  diagnostic: TypeScript.Diagnostic;
};

const require = createRequire(import.meta.url);
let cachedTypeScript: typeof TypeScript | undefined;

type SemanticProjectSelection = {
  /**
   * Stable cache key for the effective TypeScript project.
   */
  key: string;

  /**
   * Directory used by the TypeScript language service host.
   */
  currentDirectory: string;
  project: ProjectConfig;

  /**
   * Configuration files that decided this selection, including the ones searched on the way.
   */
  configFiles: string[];
};

/**
 * Parsed tsconfig files and the selection each file got, valid until the configuration changes.
 */
type SemanticProjectCache = {
  projects: Map<string, ProjectConfig>;
  selections: Map<string, SemanticProjectSelection>;
};

type ScriptContent = {
  snapshot: TypeScript.IScriptSnapshot | undefined;

  /**
   * Why there is no snapshot.
   */
  readFailure?: ResolverDiagnostic;
};

type ScriptState = ScriptContent & {
  version: number;

  /**
   * The program asked for the file. A file known only from a file event is outside it.
   */
  inProgram: boolean;

  /**
   * Whether the snapshot declares ambient types, once asked. A snapshot never changes.
   */
  hasAmbientTypes?: boolean;
};

export const createSemanticProjectCache = (): SemanticProjectCache => {
  return {
    projects: new Map(),
    selections: new Map(),
  };
};

export const getSemanticProjectSelection = (
  options: GetSemanticProjectSelectionOptions,
): SemanticProjectSelection => {
  const { config, cache, filePath } = options;

  const start = config.tsconfig
    ? normalizePath(resolve(config.tsconfig))
    : filePath && findNearestFile(dirname(resolve(filePath)), ["tsconfig.json"]);
  const defaultStart = start ?? findNearestFile(process.cwd(), ["tsconfig.json"]);
  const file = filePath && normalizePath(resolve(filePath));
  const cacheKey = `${defaultStart ?? ""}\0${file ?? ""}`;
  const cached = cache.selections.get(cacheKey);

  if (cached) {
    return cached;
  }

  /* A file created later must search again, so only an existing file keeps its answer. */
  const exists = file !== undefined && existsSync(file);
  const { owner, searched } =
    defaultStart && exists
      ? findOwningTsconfig({
          start: defaultStart,
          file,
          cache,
        })
      : {
          owner: defaultStart,
          searched: defaultStart ? [defaultStart] : [],
        };
  const project = readCachedProject(owner, cache);
  const selection: SemanticProjectSelection = {
    key: start && owner ? `tsconfig:${owner}` : "default",
    currentDirectory: start && owner ? dirname(owner) : process.cwd(),
    project,
    configFiles: [
      ...new Set(searched.flatMap((tsconfig) => readCachedProject(tsconfig, cache).configFiles)),
    ],
  };

  if (exists) {
    cache.selections.set(cacheKey, selection);
  }

  return selection;
};

const readCachedProject = (
  tsconfigFile: string | undefined,
  cache: SemanticProjectCache,
): ProjectConfig => {
  const key = tsconfigFile ?? "";
  const cached = cache.projects.get(key);

  if (cached) {
    return cached;
  }

  const project = readProjectConfig(loadTypeScript(), tsconfigFile);
  cache.projects.set(key, project);

  return project;
};

/**
 * The tsconfig that lists `file`: `start` or a project it references. A file no project lists stays
 * with `start`, after one more look if it was created since the configs were read: listing a
 * project again is too slow to repeat for every consumer outside it.
 */
const findOwningTsconfig = (
  options: FindOwningTsconfigOptions,
): {
  owner: string;
  searched: string[];
} => {
  const { start, file, cache } = options;

  const search = (): {
    owner: string | undefined;
    searched: string[];
  } => {
    const searched = new Set<string>();
    const visit = (tsconfig: string): string | undefined => {
      if (searched.has(tsconfig)) {
        return undefined;
      }

      searched.add(tsconfig);
      const project = readCachedProject(tsconfig, cache);

      if (project.fileNames.includes(file)) {
        return tsconfig;
      }

      for (const reference of project.references) {
        const owner = visit(reference);

        if (owner) {
          return owner;
        }
      }

      return undefined;
    };

    return {
      owner: visit(start),
      searched: [...searched],
    };
  };
  const first = search();

  if (first.owner) {
    return {
      owner: first.owner,
      searched: first.searched,
    };
  }

  const { mtimeMs, birthtimeMs } = statSync(file);
  const stale = first.searched.filter(
    (tsconfig) => readCachedProject(tsconfig, cache).readAt <= Math.max(mtimeMs, birthtimeMs),
  );

  if (stale.length === 0) {
    return {
      owner: start,
      searched: first.searched,
    };
  }

  for (const tsconfig of stale) {
    cache.projects.delete(tsconfig);
  }

  const second = search();

  return {
    owner: second.owner ?? start,
    searched: second.searched,
  };
};

export class TypeScriptSemanticService {
  private readonly currentDirectory: string;
  private readonly rootFiles = new Set<string>();
  private readonly scripts = new Map<string, ScriptState>();
  private readonly ts: typeof TypeScript;
  private readonly compilerOptions: TypeScript.CompilerOptions;
  private readonly tsconfigFile: string | undefined;
  private readonly diagnostics: ResolverDiagnostic[];
  private readonly documentRegistry: TypeScript.DocumentRegistry;
  private languageService: TypeScript.LanguageService | undefined;
  /**
   * A file appeared or disappeared. The language service keeps failed module resolutions while no
   * file changes version, so it has to start over; the shared registry keeps the parsed files.
   */
  private isFilesChanged = false;
  /**
   * Changes whenever a root file or a script version does, so that asking for the program between
   * changes does not compare every file.
   */
  private projectVersion = 0;
  /**
   * Missing paths by specifier and importing file, for the current project version: every schema
   * goes through the same few imports.
   */
  private readonly moduleCandidates = new Map<string, string[]>();
  private readonly syntaxDiagnostics = new Map<string, ResolverDiagnostic>();
  constructor(options: TypeScriptSemanticServiceOptions) {
    const { project } = options;

    this.ts = loadTypeScript();
    this.currentDirectory = normalizePath(resolve(options.currentDirectory));
    this.documentRegistry = createDocumentRegistry(this.ts, this.currentDirectory);
    this.compilerOptions = project.options;
    this.tsconfigFile = project.tsconfigFile;
    this.diagnostics = project.diagnostics;

    for (const filePath of project.fileNames) {
      this.rootFiles.add(normalizePath(filePath));
    }
  }
  /**
   * Makes a readable file part of the program; otherwise returns why it cannot be.
   */
  ensureFile(filePath: string): ResolverDiagnostic | undefined {
    const normalized = normalizePath(resolve(filePath));
    const script = this.scripts.get(normalized) ?? {
      version: 0,
      ...readScript(normalized),
    };
    this.scripts.set(normalized, {
      ...script,
      inProgram: true,
    });

    if (script.snapshot && !this.rootFiles.has(normalized)) {
      this.rootFiles.add(normalized);
      this.changeProject();
    }

    return script.readFailure;
  }
  updateFile(filePath: string, source: string): void {
    const normalized = normalizePath(resolve(filePath));
    this.rootFiles.add(normalized);
    this.changeProject();
    const previous = this.scripts.get(normalized);
    this.scripts.set(normalized, {
      version: (previous?.version ?? 0) + 1,
      snapshot: this.ts.ScriptSnapshot.fromString(source),
      inProgram: true,
    });
  }
  /**
   * Returns whether the file is part of this project and declares ambient types, before or after
   * the change.
   */
  invalidateFile(filePath: string): boolean {
    const normalized = normalizePath(resolve(filePath));
    const previous = this.scripts.get(normalized);
    const isScript = isScriptFile(normalized);

    if (!previous && !isScript) {
      return false;
    }

    const content = readScript(normalized);
    const { snapshot } = content;
    this.syntaxDiagnostics.delete(normalized);
    this.changeProject();

    if (Boolean(previous?.snapshot) !== Boolean(snapshot)) {
      this.isFilesChanged = true;
      this.updateRootFile(normalized, snapshot !== undefined);
    }

    const next: ScriptState = {
      version: (previous?.version ?? 0) + 1,
      ...content,
      inProgram: previous?.inProgram ?? false,
    };
    this.scripts.set(normalized, next);

    return (
      isScript &&
      (previous?.inProgram || this.rootFiles.has(normalized)) &&
      [previous, next].some((state) => {
        return state !== undefined && this.hasAmbientTypes(normalized, state);
      })
    );
  }
  /**
   * Project files of the current program that declare ambient types. Empty before a program exists.
   */
  getAmbientFiles(): string[] {
    const program = this.languageService?.getProgram();

    return (program?.getSourceFiles() ?? [])
      .filter((sourceFile) => {
        return (
          !isExternalPath(normalizePath(sourceFile.fileName)) &&
          declaresAmbientTypes(this.ts, sourceFile)
        );
      })
      .map((sourceFile) => normalizePath(sourceFile.fileName));
  }
  private changeProject(): void {
    this.projectVersion += 1;
    this.moduleCandidates.clear();
  }
  private updateRootFile(filePath: string, exists: boolean): void {
    if (!exists) {
      this.rootFiles.delete(filePath);
    } else if (readProjectConfig(this.ts, this.tsconfigFile).fileNames.includes(filePath)) {
      this.rootFiles.add(filePath);
    }
  }
  /**
   * The program with a module a resolved import may name, which it may not hold yet.
   */
  getProgramWith(filePath: string): TypeScript.Program | undefined {
    const program = this.getProgram();

    if (!program || program.getSourceFile(filePath)) {
      return program;
    }

    this.ensureFile(filePath);

    return this.getProgram();
  }
  /**
   * Resolves an import with the project's options. `candidates` are the missing source paths tried
   * in the project: creating one of them makes the import resolve to it. Without `directoryExists`
   * on the host TypeScript also tries the paths in directories that do not exist yet.
   */
  resolveModule(
    specifier: string,
    fromFile: string,
  ): {
    path?: string;
    candidates: string[];
  } {
    const { ts } = this;
    const candidates = new Set<string>();
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      normalizePath(resolve(fromFile)),
      this.compilerOptions,
      {
        fileExists: (fileName) => {
          const exists = ts.sys.fileExists(fileName);
          const normalized = normalizePath(fileName);

          if (!exists && !isExternalPath(normalized) && !normalized.endsWith("/package.json")) {
            candidates.add(normalized);
          }

          return exists;
        },
        readFile: ts.sys.readFile,
        realpath: ts.sys.realpath,
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
        getCurrentDirectory: () => {
          return this.currentDirectory;
        },
      },
    );

    return {
      path: resolvedModule && normalizePath(resolvedModule.resolvedFileName),
      candidates: [...candidates],
    };
  }
  findModuleCandidates(specifier: string, fromFile: string): string[] {
    const key = JSON.stringify([specifier, fromFile]);
    const known = this.moduleCandidates.get(key);

    if (known) {
      return known;
    }

    const { candidates } = this.resolveModule(specifier, fromFile);
    this.moduleCandidates.set(key, candidates);

    return candidates;
  }
  getProgram(): TypeScript.Program | undefined {
    return this.getLanguageService().getProgram();
  }
  getTypeScript(): typeof TypeScript {
    return this.ts;
  }
  getDiagnostics(): ResolverDiagnostic[] {
    return [...this.diagnostics, ...this.syntaxDiagnostics.values()];
  }
  /**
   * Reports the first syntax error of a file. It stays among the service diagnostics until the file
   * changes. `filePath` is what to call the file, which may be an in-memory source.
   */
  checkSyntax(options: CheckSyntaxOptions): ResolverDiagnostic | undefined {
    const { program, sourceFile, filePath = normalizePath(sourceFile.fileName) } = options;

    const [first] = program.getSyntacticDiagnostics(sourceFile);

    if (!first) {
      return undefined;
    }

    const diagnostic: ResolverDiagnostic = {
      code: "source-parse-failed",
      message: DiagnosticMessages.SOURCE_PARSE_FAILED(filePath),
      filePath,
      cause: formatTsDiagnostic({
        ts: this.ts,
        diagnostic: first,
      }),
    };
    this.syntaxDiagnostics.set(normalizePath(sourceFile.fileName), diagnostic);

    return diagnostic;
  }
  dispose(): void {
    this.languageService?.dispose();
    this.languageService = undefined;
  }
  private getLanguageService(): TypeScript.LanguageService {
    if (this.languageService && !this.isFilesChanged) {
      return this.languageService;
    }

    const host: TypeScript.LanguageServiceHost = {
      getCompilationSettings: () => {
        return this.compilerOptions;
      },
      getCurrentDirectory: () => {
        return this.currentDirectory;
      },
      getDefaultLibFileName: (options) => {
        return this.ts.getDefaultLibFilePath(options);
      },
      getProjectVersion: () => {
        return String(this.projectVersion);
      },
      getScriptFileNames: () => {
        return [...this.rootFiles];
      },
      getScriptSnapshot: (fileName) => {
        return this.getScriptSnapshot(fileName);
      },
      getScriptVersion: (fileName) => {
        return String(this.getScriptVersion(fileName));
      },
      readDirectory: this.ts.sys.readDirectory,
      readFile: this.ts.sys.readFile,
      fileExists: this.ts.sys.fileExists,
      directoryExists: this.ts.sys.directoryExists,
      getDirectories: this.ts.sys.getDirectories,
      realpath: this.ts.sys.realpath,
    };
    const previous = this.languageService;
    this.isFilesChanged = false;
    this.languageService = this.ts.createLanguageService(host, this.documentRegistry);

    if (previous) {
      this.languageService.getProgram();
      previous.dispose();
    }

    return this.languageService;
  }
  private getScriptSnapshot(fileName: string): TypeScript.IScriptSnapshot | undefined {
    return this.getOrLoadScript(fileName)?.snapshot;
  }
  private getScriptVersion(fileName: string): number {
    return this.getOrLoadScript(fileName)?.version ?? 0;
  }
  private hasAmbientTypes(fileName: string, state: ScriptState): boolean {
    const { snapshot } = state;

    if (!snapshot) {
      return false;
    }

    state.hasAmbientTypes ??= declaresAmbientTypes(
      this.ts,
      this.ts.createSourceFile(
        fileName,
        snapshot.getText(0, snapshot.getLength()),
        this.ts.ScriptTarget.Latest,
      ),
    );

    return state.hasAmbientTypes;
  }
  private getOrLoadScript(fileName: string): ScriptState | undefined {
    const normalized = normalizePath(resolve(fileName));
    const existing = this.scripts.get(normalized);

    if (existing) {
      existing.inProgram = true;

      return existing;
    }

    const content = readScript(normalized);

    if (!content.snapshot) {
      return undefined;
    }

    const script = {
      version: 0,
      ...content,
      inProgram: true,
    };
    this.scripts.set(normalized, script);

    return script;
  }
}

type ProjectConfig = {
  tsconfigFile: string | undefined;
  options: TypeScript.CompilerOptions;
  fileNames: string[];

  /**
   * Config files of the projects this one references.
   */
  references: string[];
  configFiles: string[];

  /**
   * Directories the `include` patterns search, where a new file joins the program.
   */
  wildcardDirectories: WildcardDirectory[];
  diagnostics: ResolverDiagnostic[];
  readAt: number;
};

const readProjectConfig = (
  ts: typeof TypeScript,
  tsconfigFile: string | undefined,
): ProjectConfig => {
  const readAt = Date.now();

  if (!tsconfigFile) {
    return {
      tsconfigFile,
      readAt,
      options: defaultCompilerOptions(ts),
      fileNames: [],
      references: [],
      configFiles: [],
      wildcardDirectories: [],
      diagnostics: [],
    };
  }

  const unreadable = (diagnostic: ResolverDiagnostic): ProjectConfig => {
    return {
      tsconfigFile,
      readAt,
      options: defaultCompilerOptions(ts),
      fileNames: [],
      references: [],
      configFiles: [tsconfigFile],
      wildcardDirectories: [],
      diagnostics: [diagnostic],
    };
  };

  if (!isFile(tsconfigFile)) {
    return unreadable({
      code: "tsconfig-not-found",
      filePath: tsconfigFile,
      message: DiagnosticMessages.TSCONFIG_NOT_FOUND(tsconfigFile),
    });
  }

  const read = parseTypeScriptConfigJson(ts, tsconfigFile);

  if (read.error) {
    return unreadable({
      code: "tsconfig-invalid",
      filePath: tsconfigFile,
      message: DiagnosticMessages.TSCONFIG_INVALID_JSON(tsconfigFile),
      cause: read.error,
    });
  }

  const unsupported = findUnsupportedTsconfigShape(read.config);
  const configFiles = new Set([tsconfigFile]);
  const parseHost: TypeScript.ParseConfigHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: ts.sys.readDirectory,
    fileExists: ts.sys.fileExists,
    readFile: (filePath) => {
      configFiles.add(normalizePath(resolve(filePath)));

      return ts.sys.readFile(filePath);
    },
  };
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    parseHost,
    dirname(tsconfigFile),
    defaultCompilerOptions(ts),
    tsconfigFile,
  );

  return {
    tsconfigFile,
    readAt,
    options: parsed.options,
    fileNames: parsed.fileNames.map(normalizePath),
    references: (parsed.projectReferences ?? []).map((reference) =>
      normalizePath(ts.resolveProjectReferencePath(reference)),
    ),
    configFiles: [...configFiles],
    wildcardDirectories: Object.entries(parsed.wildcardDirectories ?? {}).map(([path, flags]) => {
      return {
        path: normalizePath(path),
        recursive: (flags & ts.WatchDirectoryFlags.Recursive) !== 0,
      };
    }),
    diagnostics: [
      ...(unsupported
        ? [
            {
              code: "tsconfig-unsupported" as const,
              filePath: tsconfigFile,
              message: DiagnosticMessages.TSCONFIG_UNSUPPORTED(tsconfigFile, unsupported),
            },
          ]
        : []),
      ...parsed.errors
        .filter((diagnostic) => diagnostic.code !== SEMANTIC_SERVICE.NO_INPUTS_ERROR)
        .map((diagnostic) => {
          return {
            code: "tsconfig-invalid" as const,
            filePath: tsconfigFile,
            message: DiagnosticMessages.TSCONFIG_INVALID_SETTING(tsconfigFile),
            cause: formatTsDiagnostic({
              ts,
              diagnostic,
            }),
          };
        }),
    ],
  };
};

const defaultCompilerOptions = (ts: typeof TypeScript): TypeScript.CompilerOptions => {
  return {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: true,
    allowJs: false,
  };
};

const readScript = (filePath: string): ScriptContent => {
  try {
    return {
      snapshot: loadTypeScript().ScriptSnapshot.fromString(readFileSync(filePath, "utf-8")),
    };
  } catch (error) {
    return {
      snapshot: undefined,
      readFailure: {
        code: isMissingFileError(error) ? "source-file-missing" : "source-read-failed",
        message: DiagnosticMessages.SOURCE_READ_FAILED(filePath),
        filePath,
        cause: errorMessage(error),
      },
    };
  }
};

const isMissingFileError = (error: unknown): boolean => {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
};

const parseTypeScriptConfigJson = (
  ts: typeof TypeScript,
  filePath: string,
): {
  config?: unknown;
  error?: string;
} => {
  const read = ts.readConfigFile(filePath, ts.sys.readFile);

  return read.error
    ? {
        error: formatTsDiagnostic({
          ts,
          diagnostic: read.error,
        }),
      }
    : { config: read.config };
};

let libraryRegistry: TypeScript.DocumentRegistry | undefined;

/**
 * The TypeScript library files never change, and parsing them is most of what a one-off generation
 * costs, so one registry keeps them for the whole process. Every other file belongs to the
 * service.
 */
const createDocumentRegistry = (
  ts: typeof TypeScript,
  currentDirectory: string,
): TypeScript.DocumentRegistry => {
  const own = ts.createDocumentRegistry(false, currentDirectory);
  const library = (libraryRegistry ??= ts.createDocumentRegistry(false));
  /* Registry paths are lower-cased on case-insensitive file systems. */
  const libraryDirectory = `${normalizePath(dirname(ts.getDefaultLibFilePath({}))).toLowerCase()}/`;
  const isLibrary = (path: string) => {
    return normalizePath(path).toLowerCase().startsWith(libraryDirectory);
  };

  return {
    ...own,
    acquireDocumentWithKey: (fileName, ...rest) => {
      return (isLibrary(fileName) ? library : own).acquireDocumentWithKey(fileName, ...rest);
    },
    updateDocumentWithKey: (fileName, ...rest) => {
      return (isLibrary(fileName) ? library : own).updateDocumentWithKey(fileName, ...rest);
    },
    releaseDocumentWithKey: (
      path: TypeScript.Path,
      key: TypeScript.DocumentRegistryBucketKey,
      scriptKind?: TypeScript.ScriptKind,
      impliedNodeFormat?: TypeScript.ResolutionMode,
    ) => {
      if (!isLibrary(path)) {
        own.releaseDocumentWithKey(
          path,
          key,
          scriptKind as TypeScript.ScriptKind,
          impliedNodeFormat,
        );
      }
    },
  };
};

const loadTypeScript = (): typeof TypeScript => {
  cachedTypeScript ??= require("typescript") as typeof TypeScript;

  return cachedTypeScript;
};

/**
 * The installed TypeScript version, read without loading the compiler.
 */
export const getTypeScriptVersion = (): string => {
  return (require("typescript/package.json") as { version: string }).version;
};

const formatTsDiagnostic = (options: FormatTsDiagnosticOptions): string => {
  const { ts, diagnostic } = options;

  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
};

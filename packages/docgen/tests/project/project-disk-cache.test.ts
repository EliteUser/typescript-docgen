import { existsSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { DocgenConfig, DocgenProject } from "../../src/index";

import { createProject, writeFiles, writeProject } from "../support/project.test-utils";
import {
  importCoreWithoutTypeScript,
  isTypeScriptLoaded,
} from "../support/typescript-load.test-utils";

type ResolveImportOptions = {
  project: DocgenProject;
  root: string;
  name: Import;
};

type BuildOptions = {
  project: DocgenProject;
  root: string;
  target: Target;
};

type BuildColdOptions = {
  root: string;
  config?: Partial<DocgenConfig>;
  targets?: Target[];
};

const FILES = {
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "tsconfig.json": JSON.stringify({
    extends: "./base.json",
    include: ["src"],
    compilerOptions: { paths: { "@lib/*": ["./src/override/*", "./src/*"] } },
  }),
  "base.json": JSON.stringify({ compilerOptions: { strict: true } }),
  "src/globals.d.ts": "declare const LAB_GLOBAL: string;\n",
  "src/shared.ts": "export interface Shared { shared?: string }\n",
  "src/a.ts":
    "import type { Shared } from './shared'\nexport interface AProps extends Shared { a: string }\n",
  "src/b.ts": "export interface BProps { b: string }\n",
  "src/c.ts":
    "import type { Extra } from './extra'\nexport interface CProps { c: string; extra?: Extra }\n",
  "src/d.ts":
    "import type { BProps } from '@lib/b'\nexport interface DProps extends BProps { d: string }\n",
  "src/index.ts": "export type { AProps } from './a'\n",
  "src/alias-barrel.ts": "export type { BProps } from '@lib/b'\n",
  "src/consumer.ts": "export {}\n",
  "node_modules/ext/package.json": JSON.stringify({
    name: "ext",
    types: "index.d.ts",
  }),
  "node_modules/ext/index.d.ts": "export interface ExtProps { e: string }\n",
};

const IMPORTS = {
  barrel: {
    specifier: "./index",
    importedName: "AProps",
  },
  alias: {
    specifier: "@lib/b",
    importedName: "BProps",
  },
  aliasBarrel: {
    specifier: "./alias-barrel",
    importedName: "BProps",
  },
  external: {
    specifier: "ext",
    importedName: "ExtProps",
  },
  missing: {
    specifier: "./missing",
    importedName: "MissingProps",
  },
};

type Import = keyof typeof IMPORTS;

const resolveImport = (options: ResolveImportOptions) => {
  const { project, root, name } = options;

  return project.resolveImportedType({
    ...IMPORTS[name],
    fromFile: join(root, "src/consumer.ts"),
  });
};

/**
 * Resolves every import and builds the schemas found, with TypeScript loaded, then writes the
 * cache.
 */
const resolveCold = (root: string, config: Partial<DocgenConfig> = {}) => {
  const project = createProject(config, cacheDirOf(root));
  const results = (Object.keys(IMPORTS) as Import[]).map((name) => {
    const imported = resolveImport({
      project,
      root,
      name,
    });
    const schema =
      imported.status === "resolved"
        ? project.getSchemaBuildResult({
            sourceFile: imported.filePath,
            typeName: imported.typeName,
          })
        : undefined;

    return {
      imported,
      schema,
    };
  });
  project.dispose();

  return results;
};

const TARGETS = {
  A: {
    sourceFile: "src/a.ts",
    typeName: "AProps",
  },
  B: {
    sourceFile: "src/b.ts",
    typeName: "BProps",
  },
  C: {
    sourceFile: "src/c.ts",
    typeName: "CProps",
  },
  D: {
    sourceFile: "src/d.ts",
    typeName: "DProps",
  },
  Missing: {
    sourceFile: "src/b.ts",
    typeName: "MissingProps",
  },
};

type Target = keyof typeof TARGETS;

const cacheDirOf = (root: string) => {
  return join(root, "node_modules", ".vite");
};

const storeOf = (root: string) => {
  return join(cacheDirOf(root), "typescript-docgen");
};

const build = (options: BuildOptions) => {
  const { project, root, target } = options;

  const { sourceFile, typeName } = TARGETS[target];

  return project.getSchemaBuildResult({
    sourceFile: join(root, sourceFile),
    typeName,
  });
};

/**
 * Builds the targets in a project with TypeScript loaded, then writes its cache.
 */
const buildCold = (options: BuildColdOptions) => {
  const { root, config = {}, targets = ["A", "B", "C", "D", "Missing"] } = options;

  const project = createProject(config, cacheDirOf(root));
  const results = targets.map((target) => {
    return build({
      project,
      root,
      target,
    });
  });
  project.dispose();

  return results;
};

const warmProjects: DocgenProject[] = [];

afterEach(() => {
  for (const project of warmProjects.splice(0)) {
    project.dispose();
  }
});

/**
 * A project from a fresh copy of the core package, with TypeScript evicted from the module cache.
 */
const openWarm = async (root: string, config: Partial<DocgenConfig> = {}) => {
  const core = await importCoreWithoutTypeScript();
  const project = new core.DocgenProject({
    config: core.resolveConfig(config),
    cacheDir: cacheDirOf(root),
  });
  warmProjects.push(project);

  return project;
};

describe("[Integration] DocgenProject disk cache", () => {
  it("Serves an unchanged schema without loading TypeScript", async () => {
    const root = writeProject(FILES);
    const config = { tsconfig: join(root, "tsconfig.json") };
    const [cold] = buildCold({
      root,
      config,
      targets: ["A"],
    });
    const project = await openWarm(root, config);

    expect(
      build({
        project,
        root,
        target: "A",
      }),
    ).toEqual(cold);
    expect(project.getDiagnostics()).toEqual([]);
    expect(isTypeScriptLoaded()).toBe(false);
  });

  it.each<{
    name: string;
    target: Target;
    change?: (root: string) => void;
    config?: Partial<DocgenConfig>;
    loadsTypeScript: boolean;
  }>([
    {
      name: "keeps a record whose files did not change",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "src/shared.ts": "export interface Shared {}\n" });
      },
      loadsTypeScript: false,
    },
    {
      name: "keeps a record whose file was touched without a change",
      target: "A",
      change: (root) => {
        return utimesSync(join(root, "src/shared.ts"), new Date(), new Date(2030, 0));
      },
      loadsTypeScript: false,
    },
    {
      name: "drops a record after a dependency changed",
      target: "A",
      change: (root) => {
        return writeFiles(root, { "src/shared.ts": "export interface Shared {}\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops a record after a dependency changed to the same size",
      target: "A",
      change: (root) => {
        return writeFiles(root, {
          "src/shared.ts": "export interface Shared { sharex?: string }\n",
        });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops a record after a missing import candidate appeared",
      target: "C",
      change: (root) => {
        return writeFiles(root, { "src/extra.ts": "export type Extra = string\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops a record after a path tried before its import appeared",
      target: "D",
      change: (root) => {
        return writeFiles(root, { "src/override/b.ts": "export interface BProps {}\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after an extended tsconfig changed",
      target: "B",
      change: (root) => {
        return writeFiles(root, {
          "base.json": JSON.stringify({ compilerOptions: { strict: false } }),
        });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after a nearer tsconfig appeared",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "src/tsconfig.json": "{}" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after the lockfile changed",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "pnpm-lock.yaml": "lockfileVersion: '9.1'\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after a file declaring ambient types changed",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "src/globals.d.ts": "declare const OTHER: number;\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "keeps records after an ordinary module appeared in the project",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "src/added.ts": "export interface Added {}\n" });
      },
      loadsTypeScript: false,
    },
    {
      name: "drops every record after a global declaration file appeared in the project",
      target: "B",
      change: (root) => {
        return writeFiles(root, { "src/added.d.ts": "declare const ADDED: number;\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after a module gained a global declaration",
      target: "B",
      change: (root) => {
        return writeFiles(root, {
          "src/shared.ts":
            "export interface Shared { shared?: string }\ndeclare global { const ADDED: number }\n",
        });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops every record after a file declaring ambient types was deleted",
      target: "B",
      change: (root) => {
        return rmSync(join(root, "src/globals.d.ts"));
      },
      loadsTypeScript: true,
    },
    {
      name: "ignores a broken cache file",
      target: "B",
      change: (root) => {
        for (const file of readdirSync(storeOf(root))) {
          writeFileSync(join(storeOf(root), file), "{");
        }
      },
      loadsTypeScript: true,
    },
    {
      name: "keeps another configuration apart",
      target: "B",
      config: { maxDepth: 1 },
      loadsTypeScript: true,
    },
    {
      name: "does not keep a build that found nothing",
      target: "Missing",
      loadsTypeScript: true,
    },
  ])("$name", async ({ target, change, config, loadsTypeScript }) => {
    const root = writeProject(FILES);
    buildCold({
      root,
    });
    change?.(root);
    const warm = build({
      project: await openWarm(root, config),
      root,
      target,
    });

    expect(isTypeScriptLoaded()).toBe(loadsTypeScript);
    expect(warm).toEqual(
      build({
        project: createProject(config),
        root,
        target,
      }),
    );
  });

  it("Rewrites a cache file it could not read on the next build", async () => {
    const root = writeProject(FILES);
    buildCold({
      root,
      config: {},
      targets: ["B"],
    });

    for (const file of readdirSync(storeOf(root))) {
      writeFileSync(join(storeOf(root), file), "{");
    }

    const rebuilding = await openWarm(root);
    build({
      project: rebuilding,
      root,
      target: "B",
    });
    rebuilding.dispose();
    const project = await openWarm(root);

    build({
      project,
      root,
      target: "B",
    });
    expect(isTypeScriptLoaded()).toBe(false);
  });

  it.each<{
    name: string;
    files: Record<string, string>;
  }>([
    {
      name: "without a lockfile",
      files: {
        ...FILES,
        "pnpm-lock.yaml": undefined,
      } as unknown as Record<string, string>,
    },
    {
      name: "with an invalid tsconfig",
      files: {
        ...FILES,
        "tsconfig.json": JSON.stringify({ include: [123] }),
      },
    },
  ])("Writes nothing $name", ({ files }) => {
    const root = writeProject(
      Object.fromEntries(Object.entries(files).filter(([, source]) => source !== undefined)),
    );
    const [result] = buildCold({
      root,
      config: {},
      targets: ["B"],
    });

    expect(result?.schema).toBeDefined();
    expect(existsSync(storeOf(root))).toBe(false);
  });

  it("Refreshes a restored schema like a built one", async () => {
    const root = writeProject(FILES);
    buildCold({
      root,
    });
    const project = await openWarm(root);
    const restored = build({
      project,
      root,
      target: "A",
    });
    const key = project.getTypeKey({
      filePath: join(root, "src/a.ts"),
      typeName: "AProps",
    });

    writeFiles(root, { "src/shared.ts": "export interface Shared { other?: string }\n" });
    expect(project.refreshFile(join(root, "src/shared.ts"))).toEqual({
      kind: "source",
      affectedKeys: [key],
    });
    expect(
      build({
        project,
        root,
        target: "A",
      }),
    ).not.toEqual(restored);

    writeFiles(root, { "tsconfig.json": JSON.stringify({ include: ["src"] }) });
    expect(project.refreshFile(join(root, "tsconfig.json"))).toEqual({
      kind: "config",
      affectedKeys: [key],
    });
  });

  it("Rebuilds restored schemas when a stored ambient file changes before TypeScript loads", async () => {
    const root = writeProject(FILES);
    buildCold({
      root,
    });
    const project = await openWarm(root);
    const restored = build({
      project,
      root,
      target: "B",
    });

    writeFiles(root, { "src/globals.d.ts": "declare const OTHER: number;\n" });
    project.refreshFile(join(root, "src/globals.d.ts"));

    expect(
      build({
        project,
        root,
        target: "B",
      }),
    ).not.toBe(restored);
  });

  it("Rebuilds restored schemas when a global declaration file appears before TypeScript loads", async () => {
    const root = writeProject(FILES);
    buildCold({
      root,
    });
    const project = await openWarm(root);
    const restored = build({
      project,
      root,
      target: "B",
    });

    writeFiles(root, { "src/added.d.ts": "declare const ADDED: number;\n" });
    project.refreshFile(join(root, "src/added.d.ts"));

    expect(
      build({
        project,
        root,
        target: "B",
      }),
    ).not.toBe(restored);
  });

  it("Reads packages again after the lockfile changed during a session", async () => {
    const root = writeProject({
      ...FILES,
      "src/uses-ext.ts":
        "import type { ExtProps } from 'ext'\nexport interface UsesExt { ext: ExtProps }\n",
    });
    const config: Partial<DocgenConfig> = { externalTypes: "resolve" };
    const target = {
      sourceFile: join(root, "src/uses-ext.ts"),
      typeName: "UsesExt",
    };
    const session = createProject(config, cacheDirOf(root));
    /* Its program reads the package before it is upgraded. */
    build({
      project: session,
      root,
      target: "B",
    });
    writeFiles(root, {
      "node_modules/ext/index.d.ts":
        "export interface ExtProps {\n  /** Upgraded. */\n  e: string\n}\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# ext upgraded\n",
    });
    session.refreshFile(join(root, "pnpm-lock.yaml"));
    const inSession = session.getSchemaBuildResult(target);
    session.dispose();
    const fresh = createProject(config).getSchemaBuildResult(target);

    expect(JSON.stringify(fresh)).toContain("Upgraded.");
    expect(inSession).toEqual(fresh);
    expect((await openWarm(root, config)).getSchemaBuildResult(target)).toEqual(fresh);
  });

  it("Serves a resolved import and its schema without loading TypeScript", async () => {
    const root = writeProject(FILES);
    const [cold] = resolveCold(root);
    const project = await openWarm(root);
    const imported = resolveImport({
      project,
      root,
      name: "barrel",
    });

    expect(imported).toEqual(cold.imported);
    expect(imported.status).toBe("resolved");
    expect(
      imported.status === "resolved" &&
        project.getSchemaBuildResult({
          sourceFile: imported.filePath,
          typeName: imported.typeName,
        }),
    ).toEqual(cold.schema);
    expect(isTypeScriptLoaded()).toBe(false);
  });

  it.each<{
    name: string;
    target: Import;
    change?: (root: string) => void;
    config?: Partial<DocgenConfig>;
    loadsTypeScript: boolean;
  }>([
    {
      name: "keeps an import whose files did not change",
      target: "barrel",
      change: (root) => {
        return writeFiles(root, { "src/b.ts": "export interface BProps {}\n" });
      },
      loadsTypeScript: false,
    },
    {
      name: "drops an import after its re-export changed",
      target: "barrel",
      change: (root) => {
        return writeFiles(root, {
          "src/index.ts": "export type { AProps } from './a'\nexport {}\n",
        });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops an import after a path tried before the one found appeared",
      target: "alias",
      change: (root) => {
        return writeFiles(root, { "src/override/b.ts": "export interface BProps {}\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "drops an import after a path tried before its re-export appeared",
      target: "aliasBarrel",
      change: (root) => {
        return writeFiles(root, { "src/override/b.ts": "export interface BProps {}\n" });
      },
      loadsTypeScript: true,
    },
    {
      name: "keeps an import from an unchanged package",
      target: "external",
      config: { externalTypes: "resolve" },
      loadsTypeScript: false,
    },
    {
      name: "drops an import after its package changed",
      target: "external",
      change: (root) => {
        return writeFiles(root, {
          "node_modules/ext/index.d.ts": "export interface ExtProps {}\n",
        });
      },
      config: { externalTypes: "resolve" },
      loadsTypeScript: true,
    },
    {
      name: "does not keep an import it could not resolve",
      target: "missing",
      loadsTypeScript: true,
    },
  ])("$name", async ({ target, change, config, loadsTypeScript }) => {
    const root = writeProject(FILES);
    resolveCold(root, config);
    change?.(root);
    const warm = resolveImport({
      project: await openWarm(root, config),
      root,
      name: target,
    });

    expect(isTypeScriptLoaded()).toBe(loadsTypeScript);
    expect(warm).toEqual(
      resolveImport({
        project: createProject(config),
        root,
        name: target,
      }),
    );
  });
});

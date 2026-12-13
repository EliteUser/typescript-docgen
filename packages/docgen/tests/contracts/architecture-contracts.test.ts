import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(__dirname, "..", "..", "..", "..");
const docgenSrcDir = resolve(rootDir, "packages", "docgen", "src");
const vitePluginSrcDir = resolve(rootDir, "packages", "vite-plugin", "src");

/**
 * Cycles between the top-level folders of `srcDir` formed by value imports and re-exports;
 * type-only ones are erased and cannot form a runtime cycle.
 */
const findFolderCycles = (srcDir: string): string[][] => {
  const graph = new Map<string, Set<string>>();

  for (const filePath of walkFiles(srcDir)) {
    const from = folderOf(srcDir, filePath);

    for (const specifier of valueImportSpecifiers(readFileSync(filePath, "utf-8"))) {
      const to = folderOf(srcDir, resolve(dirname(filePath), specifier));

      if (to !== from) {
        graph.set(from, (graph.get(from) ?? new Set()).add(to));
      }
    }
  }

  /* A cycle is reported once, from its alphabetically first folder. */
  const cycles = new Map<string, string[]>();
  const visit = (folder: string, path: string[]): void => {
    for (const next of graph.get(folder) ?? []) {
      if (next === path[0]) {
        cycles.set(path.join(), [...path, next]);
      } else if (next > path[0] && !path.includes(next)) {
        visit(next, [...path, next]);
      }
    }
  };

  for (const folder of graph.keys()) {
    visit(folder, [folder]);
  }

  return [...cycles.values()];
};

const valueImportSpecifiers = (source: string): string[] => {
  const pattern = /^(?:import|export)\s+(?!type\b)[^;]*?\sfrom\s+["'](\.{1,2}\/[^"']+)["']/gm;

  return [...source.matchAll(pattern)].map((match) => match[1]);
};

/**
 * The top-level folder of `srcDir` that holds the module, or `.` for a module at its root.
 */
const folderOf = (srcDir: string, modulePath: string): string => {
  const segments = relative(srcDir, modulePath).split(/[\\/]/);
  const isFolder =
    segments.length > 1 || (existsSync(modulePath) && statSync(modulePath).isDirectory());

  return isFolder ? segments[0] : ".";
};

const sourceFiles = (dirs: string[]): string[] => {
  return dirs.flatMap((dir) => walkFiles(dir)).sort();
};

const walkFiles = (dir: string): string[] => {
  const result: string[] = [];

  for (const entry of readdirSync(dir)) {
    const filePath = resolve(dir, entry);
    const stat = statSync(filePath);

    if (stat.isDirectory()) {
      result.push(...walkFiles(filePath));
    } else if (filePath.endsWith(".ts")) {
      result.push(filePath);
    }
  }

  return result;
};

const importsModule = (source: string, moduleName: string): boolean => {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  return new RegExp(
    String.raw`(?:import|export)\s+(?:type\s+)?[\s\S]*?\sfrom\s+["']${escaped}["']`,
  ).test(source);
};

const toRepoPaths = (filePaths: string[]): string[] => {
  return filePaths.map((filePath) => relative(rootDir, filePath).replace(/\\/g, "/")).sort();
};

describe("[Contracts] Architecture", () => {
  it("Keeps TypeScript checker APIs behind semantic modules", () => {
    const offenders = sourceFiles([docgenSrcDir, vitePluginSrcDir]).filter((filePath) => {
      const source = readFileSync(filePath, "utf-8");
      const importsTypeScript =
        importsModule(source, "typescript") || source.includes('require("typescript")');
      const semanticDir = resolve(docgenSrcDir, "semantic");

      return (
        importsTypeScript &&
        !filePath.startsWith(`${semanticDir}\\`) &&
        !filePath.startsWith(`${semanticDir}/`)
      );
    });

    expect(toRepoPaths(offenders)).toEqual([]);
  });

  it("Keeps Vite APIs out of core docgen", () => {
    const offenders = sourceFiles([docgenSrcDir]).filter((filePath) => {
      const source = readFileSync(filePath, "utf-8");

      return importsModule(source, "vite");
    });

    expect(toRepoPaths(offenders)).toEqual([]);
  });

  it("Keeps the Vite transform syntax-only", () => {
    const source = readFileSync(resolve(vitePluginSrcDir, "transform", "transform.ts"), "utf-8");

    expect(source).toContain("oxc-parser");
    expect(importsModule(source, "typescript")).toBe(false);
    expect(source).not.toContain("TypeScriptSemanticService");
    expect(source).not.toContain("new DocgenProject");
    expect(source).not.toMatch(/import\s+\{[^}]*DocgenProject/);
    expect(source).not.toContain("resolveConfig");
  });

  it("Keeps value imports between source folders acyclic", () => {
    const cycles = [docgenSrcDir, vitePluginSrcDir].flatMap((srcDir) => {
      return findFolderCycles(srcDir).map((cycle) => {
        return `${relative(rootDir, srcDir).replace(/\\/g, "/")}: ${cycle.join(" -> ")}`;
      });
    });

    expect(cycles).toEqual([]);
  });
});

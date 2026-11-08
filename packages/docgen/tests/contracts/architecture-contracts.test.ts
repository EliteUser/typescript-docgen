import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(__dirname, "..", "..", "..", "..");
const docgenSrcDir = resolve(rootDir, "packages", "docgen", "src");
const vitePluginSrcDir = resolve(rootDir, "packages", "vite-plugin", "src");

describe("architecture contracts", () => {
  it("keeps TypeScript checker APIs behind semantic modules", () => {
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

  it("keeps Vite APIs out of core docgen", () => {
    const offenders = sourceFiles([docgenSrcDir]).filter((filePath) => {
      const source = readFileSync(filePath, "utf-8");
      return importsModule(source, "vite");
    });

    expect(toRepoPaths(offenders)).toEqual([]);
  });

  it("keeps the Vite transform syntax-only", () => {
    const source = readFileSync(resolve(vitePluginSrcDir, "transform", "transform.ts"), "utf-8");

    expect(source).toContain("oxc-parser");
    expect(importsModule(source, "typescript")).toBe(false);
    expect(source).not.toContain("TypeScriptSemanticService");
    expect(source).not.toContain("SemanticPropertyResolver");
    expect(source).not.toContain("new DocgenProject");
    expect(source).not.toMatch(/import\s+\{[^}]*DocgenProject/);
    expect(source).not.toContain("resolveConfig");
  });
});

function sourceFiles(dirs: string[]): string[] {
  return dirs.flatMap((dir) => walkFiles(dir)).sort();
}

function walkFiles(dir: string): string[] {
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
}

function importsModule(source: string, moduleName: string): boolean {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    String.raw`(?:import|export)\s+(?:type\s+)?[\s\S]*?\sfrom\s+["']${escaped}["']`,
  ).test(source);
}

function toRepoPaths(filePaths: string[]): string[] {
  return filePaths.map((filePath) => relative(rootDir, filePath).replace(/\\/g, "/")).sort();
}

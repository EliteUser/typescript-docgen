import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";

import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { resolveConfig } from "../../src/public/config";
import { assertMedianUnder, writeScaledProject } from "../support/perf";
import { writeFiles } from "../support/project";

// Stage 0 scenarios (docs/simplification-plan.md): one-off generation, the first schema of a large
// project, an edit to it, and a configuration change. Stage 2 adds a start from the disk cache.
const large = writeScaledProject(1_000);
const largeTarget = { sourceFile: large.targetFile, typeName: "TargetProps" };
const crossFileRoot = mkdtempSync(join(tmpdir(), "oxc-docgen-perf-cross-file-"));
writeFiles(crossFileRoot, {
  "tsconfig.json": "{}",
  "types.ts": [
    "export type ButtonSize = 's' | 'm' | 'l'",
    "export interface BaseProps { /** Identifier. */ id?: string }",
  ].join("\n"),
  "button.ts": [
    "import type { BaseProps, ButtonSize } from './types'",
    "export interface ButtonProps extends BaseProps { /** Size. */ size?: ButtonSize }",
  ].join("\n"),
});
const editProject = new DocgenProject({ config: resolveConfig() });
editProject.getSchemaBuildResult(largeTarget);
let edits = 0;

afterAll(() => {
  editProject.dispose();
  rmSync(large.root, { force: true, recursive: true });
  rmSync(crossFileRoot, { force: true, recursive: true });
});

describe("core performance budgets", () => {
  it("keeps a one-off generation from source under 25 ms", () => {
    assertMedianUnder("one-off source generation", 25, 5, 31, () => {
      generateDocsFromSource({
        source: "export interface ButtonProps { /** Label. */ label: string; disabled?: boolean }",
        fileName: "button.ts",
        typeName: "ButtonProps",
      });
    });
  });

  it("keeps a one-off cross-file generation under 40 ms", () => {
    assertMedianUnder("one-off cross-file generation", 40, 3, 15, () => {
      generateDocs({ filePath: join(crossFileRoot, "button.ts"), typeName: "ButtonProps" });
    });
  });

  it("keeps the first schema of a 1,000-file project under 400 ms", () => {
    assertMedianUnder("first schema of a large project", 400, 1, 7, () => {
      const project = new DocgenProject({ config: resolveConfig() });
      project.getSchemaBuildResult(largeTarget);
      project.dispose();
    });
  });

  it("keeps a warm start of a 1,000-file project under 30 ms", () => {
    const cacheDir = join(large.root, "node_modules", ".cache");
    const cold = new DocgenProject({ config: resolveConfig(), cacheDir });
    cold.getSchemaBuildResult(largeTarget);
    cold.dispose();
    assertMedianUnder("warm start of a large project", 30, 1, 9, () => {
      const project = new DocgenProject({ config: resolveConfig(), cacheDir });
      if (!project.getSchemaBuildResult(largeTarget)?.schema) throw new Error("Expected a schema");
      project.dispose();
    });
  });

  it("keeps edit to schema in a 1,000-file project under 60 ms", () => {
    assertMedianUnder("edit to schema in a large project", 60, 3, 21, () => {
      edits += 1;
      writeFileSync(
        large.leafFile,
        `export interface LeafProps { /** Token ${edits}. */ token?: string }\n`,
      );
      editProject.refreshFile(large.leafFile);
      editProject.getSchemaBuildResult(largeTarget);
    });
  });

  it("keeps a configuration refresh of a 1,000-file project under 400 ms", () => {
    assertMedianUnder("configuration refresh of a large project", 400, 1, 9, () => {
      editProject.refreshFile(large.configFile);
    });
  });
});

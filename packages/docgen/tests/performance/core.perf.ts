import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/config";
import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { assertMedianUnder, writeScaledProject } from "../support/perf.test-utils";
import { writeFiles } from "../support/project.test-utils";

/*
 * One-off generation, repeated type parts, the first schema of a large project, an edit to it, a
 * configuration change, and a start from the disk cache.
 */
const large = writeScaledProject(1_000);

const largeTarget = {
  sourceFile: large.targetFile,
  typeName: "TargetProps",
};

/*
 * Each level uses the previous one twice, so a walk that repeats a part it already read doubles with
 * every level.
 */
const repeatedAliases = [
  "type Same<T> = T",
  "type Level0<T> = T & T",
  ...Array.from({ length: 15 }, (_, index) => {
    return `type Level${index + 1}<T> = Level${index}<T> & Same<Level${index}<T>>`;
  }),
  "export type Target = Level15<{ own: string }>",
].join("\n");

const crossFileRoot = mkdtempSync(join(tmpdir(), "typescript-docgen-perf-cross-file-"));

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
  rmSync(large.root, {
    force: true,
    recursive: true,
  });
  rmSync(crossFileRoot, {
    force: true,
    recursive: true,
  });
});

describe("[Performance] Core budgets", () => {
  it("Keeps a one-off generation from source under 25 ms", () => {
    assertMedianUnder({
      label: "one-off source generation",
      budgetMs: 25,
      warmups: 5,
      samples: 31,
      operation: () => {
        generateDocsFromSource({
          source:
            "export interface ButtonProps { /** Label. */ label: string; disabled?: boolean }",
          fileName: "button.ts",
          typeName: "ButtonProps",
        });
      },
    });
  });

  it("Keeps a type built from repeated aliases under 60 ms", () => {
    assertMedianUnder({
      label: "repeated aliases",
      budgetMs: 60,
      warmups: 3,
      samples: 5,
      operation: () => {
        generateDocsFromSource({
          source: repeatedAliases,
          fileName: "aliases.ts",
          typeName: "Target",
        });
      },
    });
  });

  it("Keeps a one-off cross-file generation under 40 ms", () => {
    assertMedianUnder({
      label: "one-off cross-file generation",
      budgetMs: 40,
      warmups: 3,
      samples: 15,
      operation: () => {
        generateDocs({
          filePath: join(crossFileRoot, "button.ts"),
          typeName: "ButtonProps",
        });
      },
    });
  });

  it("Keeps the first schema of a 1,000-file project under 400 ms", () => {
    assertMedianUnder({
      label: "first schema of a large project",
      budgetMs: 400,
      warmups: 1,
      samples: 7,
      operation: () => {
        const project = new DocgenProject({ config: resolveConfig() });
        project.getSchemaBuildResult(largeTarget);
        project.dispose();
      },
    });
  });

  it("Keeps a warm start of a 1,000-file project under 30 ms", () => {
    const cacheDir = join(large.root, "node_modules", ".cache");
    const cold = new DocgenProject({
      config: resolveConfig(),
      cacheDir,
    });
    cold.getSchemaBuildResult(largeTarget);
    cold.dispose();
    assertMedianUnder({
      label: "warm start of a large project",
      budgetMs: 30,
      warmups: 1,
      samples: 9,
      operation: () => {
        const project = new DocgenProject({
          config: resolveConfig(),
          cacheDir,
        });

        if (!project.getSchemaBuildResult(largeTarget)?.schema) {
          throw new Error("Expected a schema");
        }

        project.dispose();
      },
    });
  });

  it("Keeps edit to schema in a 1,000-file project under 60 ms", () => {
    assertMedianUnder({
      label: "edit to schema in a large project",
      budgetMs: 60,
      warmups: 3,
      samples: 21,
      operation: () => {
        edits += 1;
        writeFileSync(
          large.leafFile,
          `export interface LeafProps {\n  /** Token ${edits}. */\n  token?: string\n}\n`,
        );
        editProject.refreshFile(large.leafFile);
        editProject.getSchemaBuildResult(largeTarget);
      },
    });

    const token = editProject
      .getSchemaBuildResult(largeTarget)
      ?.schema?.entries[0].properties.find((property) => property.name === "token");
    expect(token?.description).toBe(`Token ${edits}.`);
  });

  it("Keeps a configuration refresh of a 1,000-file project under 400 ms", () => {
    assertMedianUnder({
      label: "configuration refresh of a large project",
      budgetMs: 400,
      warmups: 1,
      samples: 9,
      operation: () => {
        editProject.refreshFile(large.configFile);
      },
    });
  });
});

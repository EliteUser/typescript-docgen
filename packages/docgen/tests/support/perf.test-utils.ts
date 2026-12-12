import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect } from "vitest";

import { writeFiles } from "./project.test-utils";

export type ScaledProject = {
  root: string;
  configFile: string;
  leafFile: string;
  targetFile: string;
};

type AssertMedianUnderOptions = {
  label: string;
  budgetMs: number;
  warmups: number;
  samples: number;
  operation: () => void;
};

/**
 * A leaf type, `modelCount` indexed models, and a target that extends the leaf and references the
 * first model. Shared by performance budgets and benchmarks; the caller removes `root`.
 */
export const writeScaledProject = (modelCount: number): ScaledProject => {
  const root = mkdtempSync(join(tmpdir(), "typescript-docgen-scaled-"));
  const files: Record<string, string> = {
    "pnpm-lock.yaml": "lockfileVersion: '9.0'",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { moduleResolution: "Bundler" },
      include: ["src/**/*.ts"],
    }),
    "src/leaf.ts": "export interface LeafProps {\n  /** Token. */\n  token?: string\n}\n",
    "src/target.ts": [
      "import type { LeafProps } from './leaf'",
      "import type { Model0 } from './models/model-0'",
      "export interface TargetProps extends LeafProps {",
      "  /** Label. */",
      "  label: string",
      "  /** Primary model. */",
      "  model?: Model0",
      "}",
    ].join("\n"),
  };

  for (let index = 0; index < modelCount; index++) {
    files[`src/models/model-${index}.ts`] =
      `export interface Model${index} { /** Id. */ id: string }\n`;
  }

  writeFiles(root, files);

  return {
    root,
    configFile: join(root, "tsconfig.json"),
    leafFile: join(root, "src", "leaf.ts"),
    targetFile: join(root, "src", "target.ts"),
  };
};

/**
 * Runs `operation` after `warmups` unmeasured runs and asserts the median of `samples` runs.
 */
export const assertMedianUnder = (options: AssertMedianUnderOptions): void => {
  const { label, budgetMs, warmups, samples, operation } = options;

  for (let index = 0; index < warmups; index++) {
    operation();
  }

  const durations = Array.from({ length: samples }, () => {
    const startedAt = performance.now();
    operation();

    return performance.now() - startedAt;
  }).sort((left, right) => left - right);
  const median = durations[Math.floor(durations.length / 2)];
  console.info(`[perf] ${label}: median=${median.toFixed(3)}ms budget=${budgetMs}ms`);
  expect(median).toBeLessThanOrEqual(budgetMs);
};

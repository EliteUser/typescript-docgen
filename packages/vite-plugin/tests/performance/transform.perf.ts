import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterAll, describe, expect, it } from "vitest";

import { TypeRegistry } from "../../src/registry/type-registry";
import { transformGetDocs } from "../../src/transform/transform";

const fixture = createFixture();
const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
registry.initialize(fixture.root);
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, { force: true, recursive: true });
});

describe("Vite transform performance budget", () => {
  it("keeps a warm inline transform under 50 ms", () => {
    for (let index = 0; index < 5; index++) {
      runTransform();
    }
    const durations = Array.from({ length: 21 }, () => {
      const startedAt = performance.now();
      runTransform();
      return performance.now() - startedAt;
    }).sort((left, right) => left - right);
    const median = durations[Math.floor(durations.length / 2)] ?? Number.POSITIVE_INFINITY;
    console.info(`[perf] warm Vite transform: median=${median.toFixed(3)}ms budget=50ms`);
    expect(median).toBeLessThanOrEqual(50);
  });
});

const runTransform = (): void => {
  const result = transformGetDocs({
    code: fixture.consumerCode,
    id: fixture.consumerFile,
    options: { compiler: registry },
  });
  if (!result) {
    throw new Error("Performance transform did not produce output.");
  }
};

type Fixture = {
  root: string;
  targetFile: string;
  consumerFile: string;
  consumerCode: string;
};

function createFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "oxc-docgen-vite-perf-"));
  const srcDir = join(root, "src");
  const modelsDir = join(srcDir, "models");
  mkdirSync(modelsDir, { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { moduleResolution: "Bundler" }, include: ["src/**/*.ts"] }),
  );
  for (let index = 0; index < 100; index++) {
    writeFileSync(
      join(modelsDir, `model-${index}.ts`),
      `export interface Model${index} { /** Id. */ id: string }\n`,
    );
  }
  const targetFile = join(srcDir, "target.ts");
  writeFileSync(targetFile, "export interface TargetProps { /** Label. */ label: string }\n");
  const consumerFile = join(srcDir, "consumer.ts");
  const consumerCode = [
    "import { getDocs } from '@synthfall/oxc-ts-docgen'",
    `import type { TargetProps } from '${targetFile.replace(/\\/g, "/")}'`,
    "export const docs = getDocs<TargetProps>()",
  ].join("\n");
  writeFileSync(consumerFile, consumerCode);
  return { root, targetFile, consumerFile, consumerCode };
}

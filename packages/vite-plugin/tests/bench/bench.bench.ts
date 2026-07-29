import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, bench, describe } from "vitest";

import { TypeRegistry } from "../../src/registry/type-registry";
import { transformGetDocs } from "../../src/transform/transform";

const fixture = createPluginBenchmarkFixture();
const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
registry.initialize(fixture.root);
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, { force: true, recursive: true });
});

describe("Vite adapter benchmarks", () => {
  bench("warm inline transform", () => {
    transformGetDocs({
      code: fixture.consumerCode,
      id: fixture.consumerFile,
      options: { compiler: registry },
    });
  });

  bench("registry source invalidation", () => {
    registry.invalidateFile(fixture.leafFile);
  });
});

type PluginBenchmarkFixture = {
  root: string;
  leafFile: string;
  targetFile: string;
  consumerFile: string;
  consumerCode: string;
};

function createPluginBenchmarkFixture(): PluginBenchmarkFixture {
  const root = mkdtempSync(join(tmpdir(), "oxc-docgen-vite-bench-"));
  const srcDir = join(root, "src");
  const modelDir = join(srcDir, "models");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { moduleResolution: "Bundler" }, include: ["src/**/*.ts"] }),
  );

  const leafFile = join(srcDir, "leaf.ts");
  writeFileSync(leafFile, "export interface LeafProps { /** Stable token. */ token?: string }\n");
  for (let index = 0; index < 100; index++) {
    writeFileSync(
      join(modelDir, `model-${index}.ts`),
      `export interface Model${index} { /** Model id. */ id: string }\n`,
    );
  }

  const targetFile = join(srcDir, "target.ts");
  writeFileSync(
    targetFile,
    [
      "import type { LeafProps } from './leaf'",
      "import type { Model0 } from './models/model-0'",
      "export interface TargetProps extends LeafProps {",
      "  /** Target label. */",
      "  label: string",
      "  /** Related model. */",
      "  model?: Model0",
      "}",
    ].join("\n"),
  );

  const consumerFile = join(srcDir, "consumer.ts");
  const normalizedTarget = targetFile.replace(/\\/g, "/");
  const consumerCode = [
    "import { getDocs } from '@synthfall/oxc-ts-docgen'",
    `import type { TargetProps } from '${normalizedTarget}'`,
    "export const docs = getDocs<TargetProps>()",
  ].join("\n");
  writeFileSync(consumerFile, consumerCode);

  return { root, leafFile, targetFile, consumerFile, consumerCode };
}

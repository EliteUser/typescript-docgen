import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterAll, describe, expect, it } from "vitest";

import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { generateDocsWithResolver } from "../../src/public/api";
import { resolveConfig } from "../../src/public/config";
import { TypeResolver } from "../../src/resolver/resolver";
import { TypeScriptSemanticService } from "../../src/semantic/semantic-service";

const roots = new Set<string>();
const crossFile = createCrossFileFixture();
const semanticFile = createSemanticFixture();
const projectFixture = createProjectFixture();
const semanticConfig = resolveConfig();
const semanticResolver = new TypeResolver(semanticConfig);
generateDocsWithResolver({
  filePath: semanticFile,
  typeName: "LinkProps",
  resolver: semanticResolver,
  config: semanticConfig,
});
const refreshProject = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
refreshProject.initialize(projectFixture.root);
refreshProject.getSchemaBuildResult({
  sourceFile: projectFixture.targetFile,
  typeName: "TargetProps",
});

afterAll(() => {
  semanticResolver.dispose();
  refreshProject.dispose();
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe("core performance budgets", () => {
  it("keeps source extraction under 15 ms", () => {
    assertMedianUnder("source extraction", 15, 5, 31, () => {
      generateDocsFromSource({
        source: "export interface ButtonProps { /** Label. */ label: string; disabled?: boolean }",
        fileName: "button.ts",
        typeName: "ButtonProps",
      });
    });
  });

  it("keeps cross-file resolution under 30 ms", () => {
    assertMedianUnder("cross-file resolution", 30, 3, 15, () => {
      generateDocs({ filePath: crossFile, typeName: "ButtonProps" });
    });
  });

  it("keeps cold semantic service creation under 1,500 ms", () => {
    assertMedianUnder("cold semantic service", 1_500, 1, 7, () => {
      const service = new TypeScriptSemanticService({
        config: resolveConfig(),
        currentDirectory: dirname(semanticFile),
        rootFiles: [semanticFile],
      });
      service.getProgram();
      service.dispose();
    });
  });

  it("keeps repeated semantic fallback under 20 ms", () => {
    assertMedianUnder("repeated semantic fallback", 20, 3, 21, () => {
      generateDocsWithResolver({
        filePath: semanticFile,
        typeName: "LinkProps",
        resolver: semanticResolver,
        config: semanticConfig,
      });
    });
  });

  it("keeps index-only startup under 150 ms", () => {
    assertMedianUnder("index-only startup", 150, 1, 9, () => {
      const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
      project.initialize(projectFixture.root);
      project.dispose();
    });
  });

  it("keeps leaf refresh under 25 ms", () => {
    assertMedianUnder("leaf refresh", 25, 3, 21, () => {
      refreshProject.refreshFile(projectFixture.leafFile);
    });
  });

  it("keeps broad configuration refresh under 250 ms", () => {
    assertMedianUnder("broad configuration refresh", 250, 1, 9, () => {
      refreshProject.refreshFile(projectFixture.configFile);
    });
  });
});

const assertMedianUnder = (
  label: string,
  budgetMs: number,
  warmups: number,
  samples: number,
  operation: () => void,
): void => {
  for (let index = 0; index < warmups; index++) {
    operation();
  }
  const durations = Array.from({ length: samples }, () => {
    const startedAt = performance.now();
    operation();
    return performance.now() - startedAt;
  }).sort((left, right) => left - right);
  const median = durations[Math.floor(durations.length / 2)] ?? Number.POSITIVE_INFINITY;
  console.info(`[perf] ${label}: median=${median.toFixed(3)}ms budget=${budgetMs}ms`);
  expect(median).toBeLessThanOrEqual(budgetMs);
};

function createRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.add(root);
  return root;
}

function createCrossFileFixture(): string {
  const root = createRoot("oxc-docgen-perf-cross-");
  writeFileSync(rootFile(root, "base.ts"), "export interface BaseProps { id?: string }\n");
  const target = rootFile(root, "button.ts");
  writeFileSync(
    target,
    "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { /** Label. */ label: string }\n",
  );
  return target;
}

function createSemanticFixture(): string {
  const root = createRoot("oxc-docgen-perf-semantic-");
  const filePath = rootFile(root, "link.ts");
  writeFileSync(
    filePath,
    [
      "type NativeProps<T extends 'a' | 'button'> = T extends 'a' ? { href?: string } : { disabled?: boolean }",
      "export type LinkProps = { /** Label. */ label: string } & NativeProps<'a'>",
    ].join("\n"),
  );
  return filePath;
}

type ProjectFixture = {
  root: string;
  configFile: string;
  leafFile: string;
  targetFile: string;
};

function createProjectFixture(): ProjectFixture {
  const root = createRoot("oxc-docgen-perf-project-");
  const srcDir = join(root, "src");
  const modelsDir = join(srcDir, "models");
  mkdirSync(modelsDir, { recursive: true });
  const configFile = join(root, "tsconfig.json");
  writeFileSync(
    configFile,
    JSON.stringify({ compilerOptions: { moduleResolution: "Bundler" }, include: ["src/**/*.ts"] }),
  );
  const leafFile = join(srcDir, "leaf.ts");
  writeFileSync(leafFile, "export interface LeafProps { /** Token. */ token?: string }\n");
  for (let index = 0; index < 100; index++) {
    writeFileSync(
      join(modelsDir, `model-${index}.ts`),
      `export interface Model${index} { /** Id. */ id: string }\n`,
    );
  }
  const targetFile = join(srcDir, "target.ts");
  writeFileSync(
    targetFile,
    "import type { LeafProps } from './leaf'\nexport interface TargetProps extends LeafProps { /** Label. */ label: string }\n",
  );
  return { root, configFile, leafFile, targetFile };
}

function rootFile(root: string, name: string): string {
  return join(root, name);
}

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, it } from "vitest";

import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { generateDocsResultWithResolver } from "../../src/public/api";
import { resolveConfig } from "../../src/public/config";
import { TypeResolver } from "../../src/resolver/resolver";
import { TypeScriptSemanticService } from "../../src/semantic/semantic-service";
import { assertMedianUnder, writeScaledProject } from "../support/perf";
import { writeFiles } from "../support/project";

const crossFile = resolve(__dirname, "..", "fixtures", "cross-file", "button.ts");
const project = writeScaledProject(100);
// The semantic fixture stays outside the scaled project so its program holds one file.
const semanticRoot = mkdtempSync(join(tmpdir(), "oxc-docgen-perf-semantic-"));
writeFiles(semanticRoot, {
  "link.ts": [
    "type NativeProps<T extends 'a' | 'button'> = T extends 'a' ? { href?: string } : { disabled?: boolean }",
    "export type LinkProps = { /** Label. */ label: string } & NativeProps<'a'>",
  ].join("\n"),
});
const semanticFile = join(semanticRoot, "link.ts");
const semanticConfig = resolveConfig();
const semanticResolver = new TypeResolver(semanticConfig);
const buildSemantic = () =>
  generateDocsResultWithResolver({
    filePath: semanticFile,
    typeName: "LinkProps",
    resolver: semanticResolver,
    config: semanticConfig,
  });
buildSemantic();
const refreshProject = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
refreshProject.initialize(project.root);
refreshProject.getSchemaBuildResult({ sourceFile: project.targetFile, typeName: "TargetProps" });

afterAll(() => {
  semanticResolver.dispose();
  refreshProject.dispose();
  rmSync(project.root, { force: true, recursive: true });
  rmSync(semanticRoot, { force: true, recursive: true });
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
    assertMedianUnder("repeated semantic fallback", 20, 3, 21, buildSemantic);
  });

  it("keeps index-only startup under 150 ms", () => {
    assertMedianUnder("index-only startup", 150, 1, 9, () => {
      const startup = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
      startup.initialize(project.root);
      startup.dispose();
    });
  });

  it("keeps leaf refresh under 25 ms", () => {
    assertMedianUnder("leaf refresh", 25, 3, 21, () => {
      refreshProject.refreshFile(project.leafFile);
    });
  });

  it("keeps broad configuration refresh under 250 ms", () => {
    assertMedianUnder("broad configuration refresh", 250, 1, 9, () => {
      refreshProject.refreshFile(project.configFile);
    });
  });
});

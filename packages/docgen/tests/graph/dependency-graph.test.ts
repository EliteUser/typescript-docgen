import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { DependencyGraph } from "../../src/graph/dependency-graph";
import { resolveConfig } from "../../src/index";
import { generateDocsResultWithResolver } from "../../src/public/api";
import { TypeResolver } from "../../src/resolver/resolver";

const normalize = (path: string): string => {
  return path.replace(/\\/g, "/");
};

describe("DependencyGraph", () => {
  it("normalizes paths and collects transitive dependents", () => {
    const graph = new DependencyGraph();

    graph.addDependency("src\\tokens.ts", "src/button.ts:ButtonProps");
    graph.addDependency("src/button.ts:ButtonProps", "src/main.tsx");

    expect(graph.getDependents("src/tokens.ts")).toEqual(new Set(["src/button.ts:ButtonProps"]));
    expect(graph.collectAffected(["src\\tokens.ts"])).toEqual([
      "src/tokens.ts",
      "src/button.ts:ButtonProps",
      "src/main.tsx",
    ]);
  });

  it("clears stale dependent edges", () => {
    const graph = new DependencyGraph();

    graph.addDependency("src/tokens.ts", "src/button.ts:ButtonProps");
    graph.clearDependent("src\\button.ts:ButtonProps");

    expect(graph.getDependents("src/tokens.ts")).toEqual(new Set());
    expect(graph.isTrackedSource("src/tokens.ts")).toBe(false);
  });

  it("replaces a dependent's previous sources", () => {
    const graph = new DependencyGraph();

    graph.addDependencies("schema:ButtonProps", ["src/base.ts", "src/tokens.ts"]);
    graph.addDependencies("schema:ButtonProps", ["src/theme.ts"]);

    expect(graph.getDependents("src/base.ts")).toEqual(new Set());
    expect(graph.getDependents("src/tokens.ts")).toEqual(new Set());
    expect(graph.getDependents("src/theme.ts")).toEqual(new Set(["schema:ButtonProps"]));
  });

  it("clears one source without removing a dependent's other edges", () => {
    const graph = new DependencyGraph();
    graph.addDependencies("schema:button", ["src/base.ts", "src/theme.ts"]);
    graph.addDependency("src/base.ts", "schema:link");

    graph.clearSource("src/base.ts");

    expect(graph.getDependents("src/base.ts")).toEqual(new Set());
    expect(graph.getDependents("src/theme.ts")).toEqual(new Set(["schema:button"]));
    expect(graph.collectAffected(["src/theme.ts"])).toEqual(["src/theme.ts", "schema:button"]);
  });
});

describe("schema dependency recording", () => {
  it("collects resolver trace records from core for barrel references", () => {
    const root = mkdtempSync(resolve(tmpdir(), "oxc-docgen-dep-records-barrel-"));
    const tokenFile = resolve(root, "tokens.ts");
    const barrelFile = resolve(root, "index.ts");
    const buttonFile = resolve(root, "button.ts");
    mkdirSync(root, { recursive: true });
    writeFileSync(tokenFile, "export type TokenName = 'primary' | 'secondary'\n");
    writeFileSync(barrelFile, "export type { TokenName } from './tokens'\n");
    writeFileSync(
      buttonFile,
      [
        "import type { TokenName } from './index'",
        "export interface ButtonProps { token?: TokenName }",
      ].join("\n"),
    );

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const result = generateDocsResultWithResolver({
      filePath: buttonFile,
      typeName: "ButtonProps",
      config,
      resolver,
    });
    resolver.dispose();
    const records = result.dependencyRecords;

    expect(records).toContainEqual({
      kind: "resolverTrace",
      filePath: normalize(barrelFile),
      entryName: "ButtonProps",
      referencedName: "TokenName",
      targetName: "TokenName",
    });
    expect(records).toContainEqual({
      kind: "resolverTrace",
      filePath: normalize(tokenFile),
      entryName: "ButtonProps",
      referencedName: "TokenName",
      targetName: "TokenName",
    });
  });

  it("explains semantic fallback property source dependencies", () => {
    const root = mkdtempSync(resolve(tmpdir(), "oxc-docgen-dep-records-semantic-"));
    const srcDir = resolve(root, "src");
    mkdirSync(srcDir, { recursive: true });

    const nativeFile = resolve(srcDir, "native.ts");
    const helperFile = resolve(srcDir, "helper.ts");
    const linkFile = resolve(srcDir, "link.ts");

    writeFileSync(
      nativeFile,
      ["export interface AnchorProps {", "  /** Link target URL. */", "  href?: string", "}"].join(
        "\n",
      ),
    );
    writeFileSync(
      helperFile,
      [
        "import type { AnchorProps } from './native'",
        "export type NativeProps<T extends 'a'> = T extends 'a' ? AnchorProps : {}",
      ].join("\n"),
    );
    writeFileSync(
      linkFile,
      [
        "import type { NativeProps } from './helper'",
        "export type LinkProps = { label: string } & NativeProps<'a'>",
      ].join("\n"),
    );

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const result = generateDocsResultWithResolver({
      filePath: linkFile,
      typeName: "LinkProps",
      config,
      resolver,
    });
    resolver.dispose();

    expect(result.dependencyRecords).toContainEqual({
      kind: "entrySource",
      filePath: normalize(linkFile),
      entryName: "LinkProps",
    });
    expect(result.dependencyRecords).toContainEqual({
      kind: "propertySource",
      filePath: normalize(nativeFile),
      entryName: "LinkProps",
      propertyName: "href",
    });
  });
});

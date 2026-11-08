import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, test } from "vitest";

import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { generateDocsResultWithResolver } from "../../src/public/api";
import { resolveConfig } from "../../src/public/config";
import { TypeResolver } from "../../src/resolver/resolver";
import { TypeScriptSemanticService } from "../../src/semantic/semantic-service";
import { writeScaledProject } from "../support/perf";
import { writeFiles } from "../support/project";

const fixturesDir = resolve(__dirname, "..", "fixtures");
const roots: string[] = [];
const writeRoot = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "oxc-docgen-bench-"));
  roots.push(root);
  writeFiles(root, files);
  return root;
};

const strictTsconfig = JSON.stringify({
  compilerOptions: {
    target: "ES2023",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
  },
  include: ["src/**/*.ts"],
});

const aliasBarrelRoot = writeRoot({
  "tsconfig.json": JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: { "@types/*": ["src/types/*"] } },
  }),
  "src/types/base.ts": [
    "export interface BaseProps {",
    "  /** Stable id. */",
    "  id?: string",
    "  /** Visual tone. */",
    "  tone?: 'neutral' | 'brand'",
    "}",
  ].join("\n"),
  "src/types/nested.ts": "export type { BaseProps as PublicBaseProps } from './base'\n",
  "src/types/index.ts": "export * from './nested'\n",
  "src/button.ts": [
    "import type { PublicBaseProps } from '@types/index'",
    "export interface ButtonProps extends PublicBaseProps {",
    "  /** Button label. */",
    "  label: string",
    "  /** Disabled state. */",
    "  disabled?: boolean",
    "}",
  ].join("\n"),
});

const semanticFile = join(
  writeRoot({
    "types.ts": [
      "export interface ButtonProps {",
      "  /** Button label. */",
      "  label: string",
      "  /** Disabled state. */",
      "  disabled?: boolean",
      "}",
    ].join("\n"),
  }),
  "types.ts",
);

const hybridLinkRoot = writeRoot({
  "native.ts": [
    "export interface AnchorProps {",
    "  /** Link target URL. */",
    "  href?: string",
    "  /** Browser target. */",
    "  target?: '_blank' | '_self'",
    "}",
  ].join("\n"),
  "helper.ts": [
    "import type { AnchorProps } from './native'",
    "export type NativeProps<T extends 'a' | 'button'> = T extends 'a'",
    "  ? AnchorProps",
    "  : { disabled?: boolean }",
  ].join("\n"),
  "link.ts": [
    "import type { NativeProps } from './helper'",
    "export type LinkProps = {",
    "  /** Accessible label. */",
    "  label: string",
    "} & NativeProps<'a'>",
  ].join("\n"),
});

const hmrRoot = writeRoot({
  "native.ts": "export interface AnchorProps { href?: string }\n",
  "helper.ts": [
    "import type { AnchorProps } from './native'",
    "export type NativeProps<T extends 'a'> = T extends 'a' ? AnchorProps : {}",
  ].join("\n"),
  "link.ts": [
    "import type { NativeProps } from './helper'",
    "export type LinkProps = { label: string } & NativeProps<'a'>",
  ].join("\n"),
});

const largeFallbackFiles: Record<string, string> = {
  "tsconfig.json": strictTsconfig,
  "src/tokens/index.ts": Array.from(
    { length: 72 },
    (_value, index) => `export type { Token${index} } from './token-${index}'`,
  ).join("\n"),
  "src/tokens/theme.ts": [
    "import type { Token0, Token1, Token2, Token3 } from './index'",
    "export type ThemeSlot = Token0 | Token1 | Token2 | Token3",
    "export type Density = 'compact' | 'comfortable'",
  ].join("\n"),
  "src/native/anchor.ts": [
    "import type { Density, ThemeSlot } from '../tokens/theme'",
    "export interface AnchorNativeProps {",
    "  /** Link target URL. */",
    "  href?: string",
    "  /** Browser target. */",
    "  target?: '_blank' | '_self'",
    "  /** Relationship hint. */",
    "  rel?: string",
    "  /** Download filename. */",
    "  download?: string",
    "  /** Native ARIA label. */",
    "  ariaLabel?: string",
    "  /** Design token slot. */",
    "  slot?: ThemeSlot",
    "  /** Density variant. */",
    "  density?: Density",
    ...Array.from(
      { length: 24 },
      (_value, index) => `  /** Native data flag ${index}. */\n  dataFlag${index}?: boolean`,
    ),
    "}",
  ].join("\n"),
  "src/native/button.ts": [
    "export interface ButtonNativeProps {",
    "  /** Disabled state. */",
    "  disabled?: boolean",
    "  /** Button type. */",
    "  type?: 'button' | 'submit'",
    "}",
  ].join("\n"),
  "src/helpers/react-like.ts": [
    "import type { AnchorNativeProps } from '../native/anchor'",
    "import type { ButtonNativeProps } from '../native/button'",
    "export type IntrinsicElementName = 'a' | 'button'",
    "export type IntrinsicElementProps = {",
    "  a: AnchorNativeProps",
    "  button: ButtonNativeProps",
    "}",
    "export type ComponentPropsWithoutRef<T extends IntrinsicElementName> = IntrinsicElementProps[T]",
  ].join("\n"),
  "src/components/link.ts": [
    "import type { ComponentPropsWithoutRef } from '../helpers/react-like'",
    "export interface OwnLinkProps {",
    "  /** Visible label. */",
    "  label: string",
    "  /** Current active state. */",
    "  active?: boolean",
    "}",
    "export type LargeLinkProps = OwnLinkProps & Omit<ComponentPropsWithoutRef<'a'>, 'children'>",
  ].join("\n"),
  "src/components/static-card.ts": [
    "export interface StaticCardProps {",
    ...Array.from(
      { length: 64 },
      (_value, index) => `  /** Static property ${index}. */\n  prop${index}?: string`,
    ),
    "}",
  ].join("\n"),
};
for (let index = 0; index < 72; index++) {
  largeFallbackFiles[`src/tokens/token-${index}.ts`] =
    `export type Token${index} = 'token-${index}' | 'token-${index}-active'\n`;
}
const largeFallbackRoot = writeRoot(largeFallbackFiles);
const largeLinkFile = join(largeFallbackRoot, "src", "components", "link.ts");

const largeProject = writeScaledProject(180);
roots.push(largeProject.root);

const repeatedFallbackConfig = resolveConfig();
const repeatedFallbackResolver = new TypeResolver(repeatedFallbackConfig);
const buildLargeLink = (resolver: TypeResolver, config = resolver.config) =>
  generateDocsResultWithResolver({
    filePath: largeLinkFile,
    typeName: "LargeLinkProps",
    resolver,
    config,
  });
buildLargeLink(repeatedFallbackResolver, repeatedFallbackConfig);
const warmSemanticService = new TypeScriptSemanticService({
  config: resolveConfig(),
  rootFiles: [semanticFile],
  currentDirectory: dirname(semanticFile),
});
warmSemanticService.getProgram();
const leafRefreshProject = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
leafRefreshProject.initialize(largeProject.root);
leafRefreshProject.getSchemaBuildResult({
  typeName: "TargetProps",
  sourceFile: largeProject.targetFile,
});
const broadRefreshProject = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
broadRefreshProject.initialize(largeProject.root);

afterAll(() => {
  warmSemanticService.dispose();
  repeatedFallbackResolver.dispose();
  leafRefreshProject.dispose();
  broadRefreshProject.dispose();
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

const refreshAfterBuild = (root: string, sourceFile: string, typeName: string, file: string) => {
  const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
  project.initialize(root);
  project.getSchemaBuildResult({ typeName, sourceFile });
  project.refreshFile(file);
  project.dispose();
};

describe("benchmarks", () => {
  test.for([
    ["parse simple interface", "simple-interface.ts", "ButtonProps"],
    ["parse type alias with JSDoc", "type-alias.ts", "ThemeConfig"],
    ["parse nested objects", "nested-objects.ts", "StyledProps"],
    ["parse generics", "generics.ts", "GenericCollectionProps"],
    ["parse advanced types", "advanced-types.ts", "Config"],
    ["parse with JSDoc tags", "jsdoc-tags.ts", "DocumentedProps"],
    ["representative component props", "real-component-props.ts", "ButtonProps"],
  ])("%s", async ([name, fileName, typeName], { bench }) => {
    const source = readFileSync(join(fixturesDir, fileName), "utf-8");
    await bench(name, () => {
      generateDocsFromSource({ source, typeName, fileName });
    }).run();
  });

  test.for([
    ["file-based with cross-file resolution", "cross-file/button.ts", "ButtonProps"],
    ["multi-level inheritance resolution", "cross-file/icon-button.ts", "IconButtonProps"],
  ])("%s", async ([name, fileName, typeName], { bench }) => {
    await bench(name, () => {
      generateDocs({ filePath: join(fixturesDir, fileName), typeName });
    }).run();
  });

  test("alias and barrel-heavy resolution", async ({ bench }) => {
    await bench("alias and barrel-heavy resolution", () => {
      generateDocs({
        filePath: join(aliasBarrelRoot, "src", "button.ts"),
        typeName: "ButtonProps",
      });
    }).run();
  });

  test("semantic service cold program creation", async ({ bench }) => {
    await bench("semantic service cold program creation", () => {
      const service = new TypeScriptSemanticService({
        config: resolveConfig(),
        rootFiles: [semanticFile],
        currentDirectory: dirname(semanticFile),
      });
      service.getProgram();
      service.dispose();
    }).run();
  });

  test("semantic service warm checker query", async ({ bench }) => {
    await bench("semantic service warm checker query", () => {
      warmSemanticService.getProgram()?.getTypeChecker();
    }).run();
  });

  test("hybrid LinkProps semantic fallback", async ({ bench }) => {
    await bench("hybrid LinkProps semantic fallback", () => {
      generateDocs({ filePath: join(hybridLinkRoot, "link.ts"), typeName: "LinkProps" });
    }).run();
  });

  test("large static-only schema build baseline", async ({ bench }) => {
    await bench("large static-only schema build baseline", () => {
      generateDocs({
        filePath: join(largeFallbackRoot, "src", "components", "static-card.ts"),
        typeName: "StaticCardProps",
        config: { analysis: "static" },
      });
    }).run();
  });

  test("large first semantic fallback schema build", async ({ bench }) => {
    await bench("large first semantic fallback schema build", () => {
      const resolver = new TypeResolver(resolveConfig());
      buildLargeLink(resolver);
      resolver.dispose();
    }).run();
  });

  test("large repeated semantic fallback schema build", async ({ bench }) => {
    await bench("large repeated semantic fallback schema build", () => {
      buildLargeLink(repeatedFallbackResolver, repeatedFallbackConfig);
    }).run();
  });

  test("project source refresh", async ({ bench }) => {
    await bench("project source refresh", () => {
      refreshAfterBuild(hmrRoot, join(hmrRoot, "link.ts"), "LinkProps", join(hmrRoot, "native.ts"));
    }).run();
  });

  test("large semantic fallback project refresh", async ({ bench }) => {
    await bench("large semantic fallback project refresh", () => {
      refreshAfterBuild(
        largeFallbackRoot,
        largeLinkFile,
        "LargeLinkProps",
        join(largeFallbackRoot, "src", "native", "anchor.ts"),
      );
    }).run();
  });

  test("large project indexOnly startup", async ({ bench }) => {
    await bench("large project indexOnly startup", () => {
      const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
      project.initialize(largeProject.root);
      project.dispose();
    }).run();
  });

  test("large project indexOnly startup plus lazy schema build", async ({ bench }) => {
    await bench("large project indexOnly startup plus lazy schema build", () => {
      const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
      project.initialize(largeProject.root);
      project.getSchemaBuildResult({
        typeName: "TargetProps",
        sourceFile: largeProject.targetFile,
      });
      project.dispose();
    }).run();
  });

  test("large project leaf dependency refresh", async ({ bench }) => {
    await bench("large project leaf dependency refresh", () => {
      leafRefreshProject.refreshFile(largeProject.leafFile);
    }).run();
  });

  test("large project config refresh", async ({ bench }) => {
    await bench("large project config refresh", () => {
      broadRefreshProject.refreshFile(largeProject.configFile);
    }).run();
  });
});

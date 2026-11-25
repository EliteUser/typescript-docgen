import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, test } from "vitest";

import { resolveConfig } from "../../src/config";
import { DocgenProject, generateDocs, generateDocsFromSource } from "../../src/index";
import { TypeResolver } from "../../src/resolver";
import { buildDocSchema } from "../../src/schema";
import { writeScaledProject } from "../support/perf.test-utils";
import { writeFiles } from "../support/project.test-utils";

type RefreshAfterBuildOptions = {
  sourceFile: string;
  typeName: string;
  file: string;
};

const fixturesDir = resolve(__dirname, "..", "fixtures");
const roots: string[] = [];

const writeRoot = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "typescript-docgen-bench-"));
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
    compilerOptions: {
      baseUrl: ".",
      paths: { "@types/*": ["src/types/*"] },
    },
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

const linkRoot = writeRoot({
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

const largeSemanticFiles: Record<string, string> = {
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
  largeSemanticFiles[`src/tokens/token-${index}.ts`] =
    `export type Token${index} = 'token-${index}' | 'token-${index}-active'\n`;
}

const largeSemanticRoot = writeRoot(largeSemanticFiles);
const largeLinkFile = join(largeSemanticRoot, "src", "components", "link.ts");

const largeProject = writeScaledProject(180);
roots.push(largeProject.root);

const repeatedSemanticConfig = resolveConfig();
const repeatedSemanticResolver = new TypeResolver(repeatedSemanticConfig);

const buildLargeLink = (resolver: TypeResolver, config = resolver.config) => {
  return buildDocSchema({
    filePath: largeLinkFile,
    typeName: "LargeLinkProps",
    resolver,
    config,
  });
};

buildLargeLink(repeatedSemanticResolver, repeatedSemanticConfig);
const warmResolver = new TypeResolver(resolveConfig());
const warmSemanticService = warmResolver.getProjectSemanticService(semanticFile);
warmSemanticService.ensureFile(semanticFile);
warmSemanticService.getProgram();
const leafRefreshProject = new DocgenProject({ config: resolveConfig() });

leafRefreshProject.getSchemaBuildResult({
  typeName: "TargetProps",
  sourceFile: largeProject.targetFile,
});

afterAll(() => {
  warmResolver.dispose();
  repeatedSemanticResolver.dispose();
  leafRefreshProject.dispose();

  for (const root of roots) {
    rmSync(root, {
      force: true,
      recursive: true,
    });
  }
});

const refreshAfterBuild = (options: RefreshAfterBuildOptions) => {
  const { sourceFile, typeName, file } = options;

  const project = new DocgenProject({ config: resolveConfig() });
  project.getSchemaBuildResult({
    typeName,
    sourceFile,
  });
  project.refreshFile(file);
  project.dispose();
};

describe("[Benchmark] Core", () => {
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
      generateDocsFromSource({
        source,
        typeName,
        fileName,
      });
    }).run();
  });

  test.for([
    ["file-based with cross-file resolution", "cross-file/button.ts", "ButtonProps"],
    ["multi-level inheritance resolution", "cross-file/icon-button.ts", "IconButtonProps"],
  ])("%s", async ([name, fileName, typeName], { bench }) => {
    await bench(name, () => {
      generateDocs({
        filePath: join(fixturesDir, fileName),
        typeName,
      });
    }).run();
  });

  test("Alias and barrel-heavy resolution", async ({ bench }) => {
    await bench("Alias and barrel-heavy resolution", () => {
      generateDocs({
        filePath: join(aliasBarrelRoot, "src", "button.ts"),
        typeName: "ButtonProps",
      });
    }).run();
  });

  test("Semantic service cold program creation", async ({ bench }) => {
    await bench("Semantic service cold program creation", () => {
      const resolver = new TypeResolver(resolveConfig());
      const service = resolver.getProjectSemanticService(semanticFile);
      service.ensureFile(semanticFile);
      service.getProgram();
      resolver.dispose();
    }).run();
  });

  test("Semantic service warm checker query", async ({ bench }) => {
    await bench("Semantic service warm checker query", () => {
      warmSemanticService.getProgram()?.getTypeChecker();
    }).run();
  });

  test("Conditional LinkProps", async ({ bench }) => {
    await bench("Conditional LinkProps", () => {
      generateDocs({
        filePath: join(linkRoot, "link.ts"),
        typeName: "LinkProps",
      });
    }).run();
  });

  test("Large first semantic schema build", async ({ bench }) => {
    await bench("Large first semantic schema build", () => {
      const resolver = new TypeResolver(resolveConfig());
      buildLargeLink(resolver);
      resolver.dispose();
    }).run();
  });

  test("Large repeated semantic schema build", async ({ bench }) => {
    await bench("Large repeated semantic schema build", () => {
      buildLargeLink(repeatedSemanticResolver, repeatedSemanticConfig);
    }).run();
  });

  test("Project source refresh", async ({ bench }) => {
    await bench("Project source refresh", () => {
      refreshAfterBuild({
        sourceFile: join(hmrRoot, "link.ts"),
        typeName: "LinkProps",
        file: join(hmrRoot, "native.ts"),
      });
    }).run();
  });

  test("Large semantic project refresh", async ({ bench }) => {
    await bench("Large semantic project refresh", () => {
      refreshAfterBuild({
        sourceFile: largeLinkFile,
        typeName: "LargeLinkProps",
        file: join(largeSemanticRoot, "src", "native", "anchor.ts"),
      });
    }).run();
  });

  test("Large project first schema build", async ({ bench }) => {
    await bench("Large project first schema build", () => {
      const project = new DocgenProject({ config: resolveConfig() });
      project.getSchemaBuildResult({
        typeName: "TargetProps",
        sourceFile: largeProject.targetFile,
      });
      project.dispose();
    }).run();
  });

  test("Large project leaf dependency refresh", async ({ bench }) => {
    await bench("Large project leaf dependency refresh", () => {
      leafRefreshProject.refreshFile(largeProject.leafFile);
    }).run();
  });

  test("Large project config refresh", async ({ bench }) => {
    await bench("Large project config refresh", () => {
      leafRefreshProject.refreshFile(largeProject.configFile);
    }).run();
  });
});

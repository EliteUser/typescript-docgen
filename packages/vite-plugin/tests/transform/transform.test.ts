import type { DocgenConfig, DocSchema } from "@synthfall/typescript-docgen";

import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseVueSfc } from "vue/compiler-sfc";

import type { TransformOptions } from "../../src/transform";
import type { TransformCompiler } from "../../src/transform/transform.types";

import { normalize, writeProject } from "../../../docgen/tests/support/project.test-utils";
import {
  createInlineSchemaReplacement,
  transformGetDocs as transformWithCompiler,
  transformVueSfcGetDocs,
} from "../../src/transform";
import { createRegistry } from "../support/registry.test-utils";
import {
  consumerCode as consumer,
  GET_DOCS_IMPORT as IMPORT,
  parseInlineSchema,
} from "../support/transform-project-fixture.test-utils";

type TransformTestOptions = {
  code: string;
  id: string;
  testOptions?: TestOptions;
};

type ExpectMappedMarkersOptions = {
  result: {
    code: string;
    map: object;
  };
  id: string;
  code: string;
  markers: string[];
};

type TransformVueOptions = {
  code: string;
  id: string;
  testOptions?: TestOptions;
};

const representativeDir = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "docgen",
  "tests",
  "fixtures",
  "representative",
);

const virtualImport = (binding: number, typeName: string): RegExp => {
  return new RegExp(
    `import __typescriptDocgenSchema${binding} from "virtual:typescript-docgen/schema\\?config=\\w+&source=[^"]+&type=${typeName}";`,
  );
};

type TestOptions = Omit<TransformOptions, "compiler"> & {
  compiler?: TransformCompiler;
  config?: Partial<DocgenConfig>;
};

const transform = (options: TransformTestOptions) => {
  const { code, id, testOptions = {} } = options;

  const { compiler, config, ...transformOptions } = testOptions;

  return transformWithCompiler({
    code,
    id,
    options: {
      ...transformOptions,
      compiler: compiler ?? createRegistry(config),
    },
  });
};

const collectMessages = () => {
  const messages: string[] = [];

  return {
    messages,
    onUnresolved: (items: string[]) => {
      return messages.push(...items);
    },
  };
};

/**
 * Writes a project with one empty consumer module and returns both paths.
 */
const writeConsumerProject = (files: Record<string, string>, consumerPath = "main.ts") => {
  const root = writeProject({
    ...files,
    [consumerPath]: "",
  });

  return {
    root,
    consumerFile: join(root, consumerPath),
  };
};

const positionOf = (
  source: string,
  needle: string,
): {
  line: number;
  column: number;
} => {
  const offset = source.indexOf(needle);

  if (offset < 0) {
    throw new Error(`Expected source to contain ${needle}`);
  }

  const before = source.slice(0, offset).split("\n");

  return {
    line: before.length - 1,
    column: before.at(-1)?.length ?? 0,
  };
};

const expectMappedMarkers = (options: ExpectMappedMarkersOptions) => {
  const { result, id, code, markers } = options;

  const sourceMap = new SourceMap({
    ...(result.map as ConstructorParameters<typeof SourceMap>[0]),
    file: id,
    sourceRoot: "",
    sourcesContent: [code],
  });

  for (const marker of markers) {
    const generated = positionOf(result.code, marker);
    const original = positionOf(code, marker);
    expect(sourceMap.findEntry(generated.line, generated.column)).toMatchObject({
      originalLine: original.line,
      originalColumn: original.column,
    });
  }
};

const BUTTON = "export interface ButtonProps { label: string }\n";
const LINK = "export interface LinkProps { href: string }\n";

describe("[Transform] getDocs transform", () => {
  describe("Inline schema serialization", () => {
    it.each([
      "</script>",
      "</ScRiPt>",
      "<!--",
      String.raw`<`,
      'backslash \\\\ and quote "',
      "interpolation ${value} and line separator end",
    ])("Preserves hostile text inside a Vue script: %s", (text) => {
      const schema = { text };
      const expression = createInlineSchemaReplacement(schema);
      const sfc = `<script setup lang="ts">const docs = ${expression};</script><template><div /></template>`;
      const parsed = parseVueSfc(sfc, {
        filename: "hostile.vue",
        sourceMap: false,
      });
      expect(parsed.errors).toEqual([]);
      expect(parsed.descriptor.scriptSetup?.content).toContain(expression);
      expect(Function(`return ${expression}`)()).toEqual(schema);
    });
  });

  describe("TransformGetDocs", () => {
    it.each([
      ["without a getDocs call", "const x = 1;"],
      ["with getDocs from another module", "import { getDocs } from './my-lib'\ngetDocs<A>()"],
      [
        "with getDocs from a docgen-like package",
        "import { getDocs } from 'my-docgen-utils'\ngetDocs<A>()",
      ],
    ])("Leaves a module %s untouched", (_name, code) => {
      expect(
        transform({
          code,
          id: "/test.ts",
        }),
      ).toBeNull();
    });

    describe("Target forms", () => {
      const files = {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: {
              "@components": ["src/components/index.ts"],
              "@components/*": ["src/components/*"],
            },
          },
        }),
        "src/components/button.ts": BUTTON,
        "src/components/index.ts":
          "export type { ButtonProps as PublicButtonProps } from './button'\n",
        "src/default.ts": "export default interface DefaultProps { label: string }\n",
      };

      it.each([
        {
          name: "a generic call",
          lines: [
            "import type { ButtonProps } from './components/button'",
            "getDocs<ButtonProps>()",
          ],
          watched: "src/components/button.ts",
        },
        {
          name: "an aliased getDocs import",
          lines: [
            "import { getDocs as docs } from '@synthfall/typescript-docgen'",
            "import type { ButtonProps } from './components/button'",
            "docs<ButtonProps>()",
          ],
          watched: "src/components/button.ts",
        },
        {
          name: "an aliased type import",
          lines: [
            "import type { ButtonProps as Props } from './components/button'",
            "getDocs<Props>()",
          ],
          watched: "src/components/button.ts",
        },
        {
          name: "a directory barrel import",
          lines: [
            "import type { PublicButtonProps } from './components'",
            "getDocs<PublicButtonProps>()",
          ],
          watched: "src/components/index.ts",
        },
        {
          name: "a tsconfig path import",
          lines: [
            "import type { ButtonProps } from '@components/button'",
            "getDocs<ButtonProps>()",
          ],
          watched: "src/components/button.ts",
        },
        {
          name: "an object target",
          lines: ["getDocs({ path: './components/button', symbol: 'ButtonProps' })"],
          watched: "src/components/button.ts",
        },
        {
          name: "an object target through a tsconfig path barrel",
          lines: ["getDocs({ path: '@components', symbol: 'PublicButtonProps' })"],
          watched: "src/components/button.ts",
        },
        {
          name: "an object target for a default export",
          lines: ["getDocs({ path: './default', symbol: 'default' })"],
          entry: "DefaultProps",
          watched: "src/default.ts",
        },
      ])("Inlines $name", ({ lines, entry = "ButtonProps", watched }) => {
        const { root, consumerFile } = writeConsumerProject(files, "src/main.ts");
        const code = lines[0].startsWith("import { getDocs")
          ? lines.join("\n")
          : consumer(...lines);
        const result = transform({
          code: `${code}\n`,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });

        expect(result!.code).not.toMatch(/getDocs[<(]|docs</);
        expect(parseInlineSchema(result!.code).entries[0].name).toBe(entry);
        expect(result!.deps).toContain(normalize(join(root, watched)));
      });
    });

    it("Inlines a representative schema with its related types and watch dependencies", () => {
      const { consumerFile } = writeConsumerProject({});
      const code = consumer(
        `import type { LinkProps } from '${normalize(join(representativeDir, "component.ts"))}'`,
        "export const docs = getDocs<LinkProps>()",
      );
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { failOnUnresolved: true },
      });
      const schema = parseInlineSchema(result!.code);

      expect(schema.entries[0].name).toBe("LinkProps");
      expect(new Set(schema.related.map((entry: { name: string }) => entry.name))).toEqual(
        new Set(["ControlTone", "DesignTokens", "SaveHandler", "TokenScale"]),
      );
      expect(result!.deps).toEqual(
        expect.arrayContaining(
          ["component.ts", "controls.ts", "tokens.ts"].map((file) =>
            normalize(join(representativeDir, file)),
          ),
        ),
      );
    });

    it("Inlines static batch registries and preserves metadata", () => {
      const { root, consumerFile } = writeConsumerProject({
        "button.ts": BUTTON,
        "link.ts": LINK,
      });
      const code = consumer(
        "const targets = [",
        "  { id: 'button-props', typeName: 'ButtonProps', path: './button', symbol: 'ButtonProps' },",
        "  { id: 'link-props', typeName: 'LinkProps', path: './link', symbol: 'LinkProps' },",
        "] as const satisfies readonly Array<{ id: string; typeName: string; path: string; symbol: string }>",
        "const examples = getDocs(targets)",
      );
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result!.code).not.toContain("getDocs(targets)");
      expect(result!.deps).toEqual(
        expect.arrayContaining([
          normalize(join(root, "button.ts")),
          normalize(join(root, "link.ts")),
        ]),
      );
      const parsed = parseInlineSchema(result!.code);
      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toMatchObject({
        id: "button-props",
        typeName: "ButtonProps",
      });
      expect(parsed[0].path).toBeUndefined();
      expect(parsed[0].symbol).toBeUndefined();
      expect(parsed[0].docs.entries[0].name).toBe("ButtonProps");
      expect(parsed[1].docs.entries[0].name).toBe("LinkProps");
    });

    it("Transforms mixed generic, object, and batch calls independently", () => {
      const { consumerFile } = writeConsumerProject({
        "button.ts": BUTTON,
        "link.ts": LINK,
      });
      const code = consumer(
        "import type { ButtonProps } from './button'",
        "const genericSchema = getDocs<ButtonProps>()",
        "const objectSchema = getDocs({ path: './link', symbol: 'LinkProps' })",
        "const examples = getDocs([{ id: 'button-props', path: './button', symbol: 'ButtonProps' }] as const)",
      );
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result!.code.match(/JSON\.parse/g)).toHaveLength(3);
      expect(result!.code).not.toMatch(/getDocs[<(]/);
    });

    it.each<{
      name: string;
      files: Record<string, string>;
      lines: string[];
      message: string;
      watched: string[];
    }>([
      {
        name: "an imported generic target that is not exported",
        files: { "types.ts": "interface PrivateProps { secret: string }\n" },
        lines: ["import type { PrivateProps } from './types'", "getDocs<PrivateProps>()"],
        message: "target module does not export that type",
        watched: ["types.ts"],
      },
      {
        name: "a generic target hidden behind re-export traversal",
        files: {
          "base.ts": "interface PrivateProps { secret: string }\n",
          "middle.ts": "export * from './base'\n",
          "index.ts": "export * from './middle'\n",
        },
        lines: ["import type { PrivateProps } from './index'", "getDocs<PrivateProps>()"],
        message: "target module does not export that type",
        watched: ["index.ts", "middle.ts", "base.ts"],
      },
      {
        name: "an object target that is not exported",
        files: { "types.ts": "interface PrivateProps { secret: string }\n" },
        lines: ["getDocs({ path: './types', symbol: 'PrivateProps' })"],
        message: "PrivateProps is not exported by the target module",
        watched: ["types.ts"],
      },
      {
        name: "a batch target that is not exported",
        files: {
          "types.ts":
            "export interface PublicProps { label: string }\ninterface PrivateProps { secret: string }\n",
        },
        lines: [
          "getDocs([",
          "  { id: 'public', path: './types', symbol: 'PublicProps' },",
          "  { id: 'private', path: './types', symbol: 'PrivateProps' },",
          "] as const)",
        ],
        message: "PrivateProps is not exported by the target module",
        watched: ["types.ts"],
      },
      {
        name: "a default-only symbol requested by name",
        files: { "base.ts": "export default interface Props { label: string }\n" },
        lines: ["getDocs({ path: './base', symbol: 'Props' })"],
        message: "Props is not exported by the target module",
        watched: ["base.ts"],
      },
      {
        name: "a default export requested through a star re-export",
        files: {
          "base.ts": "export default interface Props { label: string }\n",
          "barrel.ts": "export * from './base'\n",
        },
        lines: ["getDocs({ path: './barrel', symbol: 'default' })"],
        message: "default is not exported by the target module",
        watched: ["barrel.ts"],
      },
    ])("Keeps $name unresolved and recoverable", ({ files, lines, message, watched }) => {
      const { root, consumerFile } = writeConsumerProject(files);
      const code = consumer(...lines);
      const registry = createRegistry();
      const { messages, onUnresolved } = collectMessages();
      const result = transform({
        code,
        id: consumerFile,
        testOptions: {
          compiler: registry,
          onUnresolved,
        },
      });

      expect(result!.code).toBe(code);
      expect(result!.deps).toEqual(
        expect.arrayContaining(watched.map((file) => normalize(join(root, file)))),
      );
      expect(messages.join("\n")).toContain(message);
      expect(registry.invalidateFile(join(root, watched.at(-1)!)).map(normalize)).toContain(
        normalize(consumerFile),
      );
      expect(() => {
        return transform({
          code,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });
      }).toThrow(message);
    });

    it("Fails a production transform only for diagnostics of its own schemas", () => {
      const root = writeProject({
        "broken.ts": "export interface Broken {\n",
        "consumer-types.ts":
          "import type { Broken } from './broken'\nexport interface Consumer { value: Broken }\n",
        "clean.ts": "export interface Clean { label: string }\n",
        "broken-docs.ts": "",
        "clean-docs.ts": "",
      });
      const registry = createRegistry();
      const options = {
        compiler: registry,
        failOnUnresolved: true,
      };

      expect(() => {
        return transform({
          code: consumer("getDocs({ path: './consumer-types', symbol: 'Consumer' })"),
          id: join(root, "broken-docs.ts"),
          testOptions: options,
        });
      }).toThrow(/source-parse-failed/);
      expect(
        transform({
          code: consumer("getDocs({ path: './clean', symbol: 'Clean' })"),
          id: join(root, "clean-docs.ts"),
          testOptions: options,
        })?.code,
      ).toContain("JSON.parse(");
    });

    it("Watches every candidate file of a missing object target", () => {
      const { root, consumerFile } = writeConsumerProject({});
      const { messages, onUnresolved } = collectMessages();
      const depsFor = (path: string) => {
        return transform({
          code: consumer(`getDocs({ path: '${path}', symbol: 'Props' })`),
          id: consumerFile,
          testOptions: {
            onUnresolved,
          },
        })?.deps;
      };
      const candidates = (...paths: string[][]) => {
        return expect.arrayContaining(paths.map((path) => normalize(join(root, ...path))));
      };

      expect(depsFor("./missing")).toEqual(candidates(["missing.ts"], ["missing", "index.ts"]));
      expect(depsFor("./aliased.js")).toEqual(
        candidates(["aliased.ts"], ["aliased.js", "index.ts"]),
      );
      expect(depsFor("./directory.v2")).toEqual(candidates(["directory.v2", "index.ts"]));
      expect(messages.join("\n")).toContain("could not resolve the target module");
    });

    it("Watches the resolved file when a relative target is excluded as external", () => {
      const { root, consumerFile } = writeConsumerProject({
        "node_modules/local-types/index.ts": "export interface Props { label: string }",
      });
      const code = consumer("getDocs({ path: './node_modules/local-types', symbol: 'Props' })");
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result?.code).toBe(code);
      expect(result?.deps).toContain(normalize(join(root, "node_modules/local-types/index.ts")));
    });

    it.each([
      ["LF with semicolon", "\n", '// leading comment\n"use client";'],
      ["LF without semicolon", "\n", '"use client"'],
      ["CRLF with semicolon", "\r\n", '"use client";'],
      ["CRLF without semicolon", "\r\n", '"use client"'],
      ["multiple directives", "\r\n", '"use strict";\r\n/* comment */ "use client" // tail'],
      ["shebang", "\n", "#!/usr/bin/env node"],
      ["shebang and directive", "\r\n", '#!/usr/bin/env node\r\n"use client"'],
    ])("Imports virtual schemas after the prologue (%s)", (_, eol, prologue) => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON }, "main.tsx");
      const code = [
        prologue,
        IMPORT,
        "import type { ButtonProps } from './button'",
        "const docs = getDocs<ButtonProps>()",
        "",
      ].join(eol);
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      const prefix = prologue + eol + "import __typescriptDocgenSchema0";
      expect(result!.code.slice(0, prefix.length)).toBe(prefix);
      expect(result!.code).toMatch(virtualImport(0, "ButtonProps"));
      expect(result!.code).toContain("const docs = __typescriptDocgenSchema0");
      expect(result!.code).not.toContain("JSON.parse(");
      expect(result!.map.mappings).not.toBe("");
      expect(result!.map.sources).toEqual([normalize(consumerFile)]);
      expect(result!.map.sourcesContent).toEqual([code]);
      expectMappedMarkers({ result: result!, id: consumerFile, code, markers: ["const docs"] });
    });

    it.each([
      ["", "// @ts-expect-error\nconst x: number = 'x'"],
      ['"use client"\r\n', "/*#__PURE__*/ init()"],
      ['"use client";', "/*#__PURE__*/ init()"],
    ])("Keeps annotations attached to the first statement (%#)", (prefix, annotated) => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = [
        prefix + annotated,
        IMPORT,
        "import type { ButtonProps } from './button'",
        "const docs = getDocs<ButtonProps>()",
      ].join("\n");
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result!.code).toMatch(virtualImport(0, "ButtonProps"));
      expect(result!.code).toContain(annotated);
    });

    it("Keeps annotated mixed imports and a trailing line comment in virtual mode", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const annotated =
        "// @ts-ignore\nimport { getDocs, generateDocs } from '@synthfall/typescript-docgen'";
      const code = [
        annotated,
        "import type { ButtonProps } from './button'",
        "const docs = getDocs<ButtonProps>() // tail",
      ].join("\n");
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result!.code).toContain(annotated);
      expect(result!.code).toContain("const docs = __typescriptDocgenSchema0 // tail\n");
      expect(result!.code).toMatch(virtualImport(0, "ButtonProps"));
    });

    it("Binds virtual batch schemas to their metadata", () => {
      const { consumerFile } = writeConsumerProject({
        "button.ts": BUTTON,
        "link.ts": LINK,
      });
      const code = [
        '"use client";',
        IMPORT,
        "const examples = getDocs([",
        "  { id: 'button-props', path: './button', symbol: 'ButtonProps' },",
        "  { id: 'link-props', path: './link', symbol: 'LinkProps' },",
        "] as const)",
      ].join("\n");
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result!.code).toMatch(virtualImport(0, "ButtonProps"));
      expect(result!.code).toMatch(virtualImport(1, "LinkProps"));
      const script = result!.code.replace(/import __typescriptDocgenSchema\d+ from [^;]+;/g, "");
      const buttonSchema: DocSchema = {
        version: 1,
        entries: [],
      };
      const linkSchema: DocSchema = {
        version: 1,
        entries: [],
      };
      const examples = Function(
        "__typescriptDocgenSchema0",
        "__typescriptDocgenSchema1",
        `${script}\nreturn examples;`,
      )(buttonSchema, linkSchema);
      expect(examples).toEqual([
        {
          id: "button-props",
          docs: buttonSchema,
        },
        {
          id: "link-props",
          docs: linkSchema,
        },
      ]);
      expect(examples[0].docs).toBe(buttonSchema);
      expect(examples[1].docs).toBe(linkSchema);
    });

    it("Applies call and import edits in original coordinates", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = [
        "const docs = getDocs<ButtonProps>()",
        IMPORT,
        "import type { ButtonProps } from './button'",
        "export const marker = 'unchanged'",
        "",
      ].join("\n");
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result!.code).toContain("import type { ButtonProps } from './button'");
      expect(result!.code).not.toContain("getDocs<ButtonProps>()");
      expect(parseInlineSchema(result!.code).entries[0].name).toBe("ButtonProps");
      expect(result!.map.sourcesContent).toEqual([code]);
      expectMappedMarkers({
        result: result!,
        id: consumerFile,
        code,
        markers: ["export const marker = 'unchanged'"],
      });
    });

    it.each([
      {
        name: "retains a getDocs import that is also used as a runtime value",
        lines: [
          "import type { ButtonProps } from './button'",
          "export const compileDocs = getDocs",
          "export const docs = getDocs<ButtonProps>()",
        ],
        kept: [IMPORT, "export const compileDocs = getDocs"],
      },
      {
        name: "keeps side-effect and mixed docgen imports",
        lines: [
          "import '@synthfall/typescript-docgen'",
          "import { generateDocs } from '@synthfall/typescript-docgen'",
          "import type { ButtonProps } from './button'",
          "export const docs = getDocs<ButtonProps>()",
          "void generateDocs",
        ],
        kept: ["import '@synthfall/typescript-docgen'", "import { generateDocs }"],
      },
    ])("$name", ({ lines, kept }) => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const result = transform({
        code: consumer(...lines),
        id: consumerFile,
      });

      for (const text of kept) {
        expect(result!.code).toContain(text);
      }

      expect(result!.code).toContain("export const docs = JSON.parse(");
    });

    it("Allocates virtual bindings around pre-existing generated-name lookalikes", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = consumer(
        "import type { ButtonProps } from './button'",
        "const __typescriptDocgenSchema0 = 'occupied'",
        "const docs = getDocs<ButtonProps>()",
      );
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result!.code).toContain("import __typescriptDocgenSchema1 from");
      expect(result!.code).toContain("const docs = __typescriptDocgenSchema1");
    });

    it("Rejects generic targets shadowed by nested type declarations", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = consumer(
        "import type { ButtonProps } from './button'",
        "function demo() { type ButtonProps = { local: number }; return getDocs<ButtonProps>() }",
        "function generic<ButtonProps>() { return getDocs<ButtonProps>() }",
        "const docs = getDocs<ButtonProps>()",
      );
      const { messages, onUnresolved } = collectMessages();
      const result = transform({
        code,
        id: consumerFile,
        testOptions: { onUnresolved },
      });

      expect(result?.code.match(/JSON\.parse/g)).toHaveLength(1);
      expect(result?.code).toContain("return getDocs<ButtonProps>()");
      expect(
        messages.filter((message) => message.includes("nested type declaration")),
      ).toHaveLength(2);
      expect(() => {
        return transform({
          code,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });
      }).toThrow(/nested type declaration/);
    });

    it("Does not transform getDocs calls shadowed by local bindings", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = consumer(
        "import type { ButtonProps } from './button'",
        "function local() { const getDocs = <T>() => ({}); return getDocs<ButtonProps>() }",
        "{ const getDocs = <T>() => ({}); getDocs<ButtonProps>() }",
        "const withParam = (getDocs: <T>() => unknown) => getDocs<ButtonProps>()",
        "class Example { render(getDocs: <T>() => unknown) { return getDocs<ButtonProps>() } }",
        "function laterLocal() { const value = getDocs<ButtonProps>(); function getDocs<T>() { return {} } return value }",
        "const schema = getDocs<ButtonProps>()",
      );
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result!.code.match(/JSON\.parse/g)).toHaveLength(1);
      expect(result!.code.match(/getDocs<ButtonProps>\(\)/g)).toHaveLength(5);
    });

    it("Keeps unresolved calls and their import in development and fails in production", () => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = consumer(
        "import type { ButtonProps } from './button'",
        "const known = getDocs<ButtonProps>()",
        "const missing = getDocs<MissingProps>()",
      );
      const result = transform({
        code,
        id: consumerFile,
      });

      expect(result!.code).toContain("JSON.parse(");
      expect(result!.code).toContain(IMPORT);
      expect(result!.code).toContain("getDocs<MissingProps>()");
      expect(() => {
        return transform({
          code,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });
      }).toThrow("could not compile all getDocs() calls");
    });

    it.each([
      {
        name: "an intersection type argument",
        lines: [
          "import type { ButtonProps } from './button'",
          "getDocs<ButtonProps & { extra: string }>()",
        ],
        message: /plain named type reference.*Name the type first/s,
      },
      {
        name: "a generic type argument",
        lines: ["import type { ButtonProps } from './button'", "getDocs<Readonly<ButtonProps>>()"],
        message: /plain named type reference.*Name the type first/s,
      },
      {
        name: "dynamic option values",
        lines: ["const path = getPath()", "getDocs({ path, symbol: 'ButtonProps' })"],
        message: /target object values must be static JSON primitives/,
      },
      {
        name: "cyclic top-level aliases",
        lines: ["const first = second", "const second = first", "getDocs(first)"],
        message: /must pass a static object or array argument/,
      },
      {
        name: "extra arguments",
        lines: ["getDocs({ path: './button', symbol: 'ButtonProps' }, trackUsage())"],
        message: /must pass exactly one static object or array argument/,
      },
      {
        name: "a registry shadowed by a local identifier",
        lines: [
          "const targets = [{ id: 'button-props', path: './button', symbol: 'ButtonProps' }] as const",
          "function loadDocs() { const targets = getRuntimeTargets(); return getDocs(targets) }",
        ],
        message: /must pass a static object or array argument/,
      },
    ])("Reports $name as unresolved", ({ lines, message }) => {
      const { consumerFile } = writeConsumerProject({ "button.ts": BUTTON });
      const code = consumer(...lines);
      const { messages, onUnresolved } = collectMessages();

      expect(
        transform({
          code,
          id: consumerFile,
          testOptions: { onUnresolved },
        }),
      ).toBeNull();
      expect(messages.join("\n")).toMatch(message);
      expect(() => {
        return transform({
          code,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });
      }).toThrow("could not compile all getDocs() calls");
    });

    it.each([
      {
        name: "a missing explicit tsconfig",
        source: undefined,
        message: /tsconfig-not-found.*tsconfig\.json/s,
      },
      {
        name: "an invalid tsconfig",
        source: "{ invalid json",
        message: /tsconfig-invalid.*tsconfig\.json/s,
      },
      {
        name: "an unsupported tsconfig shape",
        source: JSON.stringify({ compilerOptions: { baseUrl: 123 } }),
        message: /tsconfig-unsupported.*baseUrl must be a string/s,
      },
    ])("Includes $name diagnostics in unresolved reports", ({ source, message }) => {
      const { root, consumerFile } = writeConsumerProject(
        source === undefined ? {} : { "tsconfig.json": source },
        "src/main.ts",
      );
      const config = { tsconfig: join(root, "tsconfig.json") };
      const code = consumer(
        "import type { ButtonProps } from '@shared/button'",
        "getDocs<ButtonProps>()",
      );
      const { messages, onUnresolved } = collectMessages();

      expect(
        transform({
          code,
          id: consumerFile,
          testOptions: {
            config,
            onUnresolved,
          },
        }),
      ).toBeNull();
      expect(messages.join("\n")).toMatch(message);
      expect(() => {
        return transform({
          code,
          id: consumerFile,
          testOptions: {
            config,
            failOnUnresolved: true,
          },
        });
      }).toThrow(message);
    });
  });

  describe("TransformVueSfcGetDocs", () => {
    const TYPES = `${BUTTON}${LINK}`;
    const transformVue = (options: TransformVueOptions) => {
      const { code, id, testOptions = {} } = options;

      const { compiler, config, ...rest } = testOptions;

      return transformVueSfcGetDocs({
        code,
        id,
        options: {
          ...rest,
          compiler: compiler ?? createRegistry(config),
        },
      });
    };

    it("Plans both script blocks with one source-wide binding allocator", () => {
      const { consumerFile } = writeConsumerProject({ "types.ts": TYPES }, "Docs.vue");
      const code = `<script lang="ts">
${IMPORT}
import type { ButtonProps } from './types'
export const buttonDocs = getDocs<ButtonProps>()
</script>
<script setup lang="ts">
${IMPORT}
import type { LinkProps } from './types'
const __typescriptDocgenSchema0 = 'occupied'
const linkDocs = getDocs<LinkProps>()
</script>
<template><div /></template>
`;
      const result = transformVue({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result!.code).toContain("buttonDocs = __typescriptDocgenSchema1");
      expect(result!.code).toContain("linkDocs = __typescriptDocgenSchema2");
      expect(result!.code).toMatch(virtualImport(1, "ButtonProps"));
      expect(result!.code).toMatch(virtualImport(2, "LinkProps"));
      expect(result!.code).toContain("<template><div /></template>");
      expect(result!.map.mappings).not.toBe("");
      expect(result!.map.sources).toEqual([normalize(consumerFile)]);
      expect(result!.map.sourcesContent).toEqual([code]);
    });

    it("Transforms setup and normal scripts in reverse source order", () => {
      const { consumerFile } = writeConsumerProject({ "types.ts": TYPES }, "Reverse.vue");
      const code = `<script setup lang="ts">\n${IMPORT}\nimport type { ButtonProps } from './types'\nconst button = getDocs<ButtonProps>()\n</script>\n<script lang="ts">\n${IMPORT}\nimport type { LinkProps } from './types'\nexport const link = getDocs<LinkProps>()\n</script><template><div /></template>`;
      const result = transformVue({
        code,
        id: consumerFile,
        testOptions: { outputMode: "virtual" },
      });

      expect(result?.code).toMatch(virtualImport(0, "ButtonProps"));
      expect(result?.code).toMatch(virtualImport(1, "LinkProps"));
      expect(result?.code).toContain("const button = __typescriptDocgenSchema0");
      expect(result?.code).toContain("export const link = __typescriptDocgenSchema1");
    });

    it.each([
      [
        "commented script tags",
        `<!-- <script lang="ts">${IMPORT}; getDocs<MissingProps>()</script> -->\n<template><div /></template>`,
      ],
      [
        "script-like template and style content",
        `<template><div>getDocs&lt;MissingProps&gt;()</div></template><style>.getDocs { color: red }</style>`,
      ],
      [
        "unsupported languages",
        `<script lang="coffee">getDocs<MissingProps>()</script><template><div /></template>`,
      ],
      [
        "external scripts",
        `<script src="./external.ts" lang="ts"></script><template><div /></template>`,
      ],
      [
        "string literals",
        `<script>const text = 'getDocs<MissingProps>()'</script><template><div /></template>`,
      ],
      [
        "malformed duplicate scripts",
        `<script>getDocs<MissingProps>()</script><script>getDocs<MissingProps>()</script><template><div /></template>`,
      ],
    ])("Skips %s", (_name, code) => {
      expect(
        transformVue({
          code,
          id: "/Skipped.vue",
          testOptions: { failOnUnresolved: true },
        }),
      ).toBeNull();
    });

    /* TypeScript does not read `.vue` files, so a type declared in the SFC itself is not a target. */
    it("Leaves a type declared in the SFC itself unresolved", () => {
      const code = `<script setup lang="ts">\n${IMPORT}\ninterface LocalProps { label: string }\nconst docs = getDocs<LocalProps>()\n</script><template><div /></template>`;
      const consumerFile = join(writeProject({ "Local.vue": code }), "Local.vue");
      const { messages, onUnresolved } = collectMessages();
      const unresolved = /getDocs<LocalProps> could not be resolved from .*Local\.vue/;

      expect(
        transformVue({
          code,
          id: consumerFile,
          testOptions: { onUnresolved },
        }),
      ).toBeNull();
      expect(messages).toEqual([expect.stringMatching(unresolved)]);
      expect(() => {
        return transformVue({
          code,
          id: consumerFile,
          testOptions: { failOnUnresolved: true },
        });
      }).toThrow(unresolved);
    });

    it.each(["", ' lang="js"', ' lang="jsx"', ' lang="ts"', ' lang="tsx"'])(
      "Transforms a script with language attribute %s",
      (attribute) => {
        const { consumerFile } = writeConsumerProject({ "types.ts": BUTTON }, "Docs.vue");
        const code = `<script${attribute}>\n${IMPORT}\nexport const docs = getDocs({ path: './types', symbol: 'ButtonProps' })\n</script><template><div /></template>`;

        expect(
          transformVue({
            code,
            id: consumerFile,
          })?.code,
        ).toContain("export const docs = JSON.parse(");
      },
    );

    it("Uses the correct script offset when an attribute contains a quoted greater-than sign", () => {
      const { consumerFile } = writeConsumerProject({ "types.ts": BUTTON }, "Quoted.vue");
      const code = `<script lang="ts" data-note="a > b">\n${IMPORT}\nimport type { ButtonProps } from './types'\nexport const docs = getDocs<ButtonProps>()\n</script><template><div /></template>`;
      const result = transformVue({
        code,
        id: consumerFile,
      });

      expect(result?.code).toContain("export const docs = JSON.parse(");
      expect(result?.code).toContain('data-note="a > b"');
    });

    it("Keeps inline hostile documentation inside a complete script", () => {
      const { consumerFile } = writeConsumerProject(
        {
          "types.ts":
            "export interface ButtonProps {\n  /** closes </script> and <!-- safely */\n  label: string\n}\n",
        },
        "Hostile.vue",
      );
      const code = `<template><div>Привет</div></template>\n<script lang="ts">\n${IMPORT}\nimport type { ButtonProps } from './types'\nexport const docs = getDocs<ButtonProps>()\n</script>\n<style>.tail { color: red }</style>\n`;
      const result = transformVue({
        code,
        id: consumerFile,
      });
      const parsed = parseVueSfc(result!.code, {
        filename: "Hostile.vue",
        sourceMap: false,
      });

      expect(parsed.errors).toEqual([]);
      expect(parsed.descriptor.script?.content).toContain("export const docs = JSON.parse(");
      const expression = result!.code.match(/JSON\.parse\((.+?)\)/s)?.[0];
      const schema = Function(`return ${expression}`)() as DocSchema;
      expect(schema.entries[0].properties[0].description).toBe("closes </script> and <!-- safely");
      expect(result!.code).toContain("<style>.tail { color: red }</style>");
      expect(result!.map.sourcesContent).toEqual([code]);
      expectMappedMarkers({
        result: result!,
        id: consumerFile,
        code,
        markers: ["export const docs", "<style>.tail"],
      });
    });

    it.each(
      (["inline", "virtual"] as const).flatMap((outputMode) => {
        return [
          {
            outputMode,
            name: "script delimiters",
            metadata: {
              title: "closes </script> and <!-- safely",
              "</ScRiPt>": "key",
            },
          },
          {
            outputMode,
            name: "special JSON keys",
            metadata: {
              "": "empty key",
              ["__proto__"]: "ordinary metadata",
            },
          },
        ];
      }),
    )("Preserves $name in $outputMode batches", ({ outputMode, metadata }) => {
      const { root, consumerFile } = writeConsumerProject({ "types.ts": BUTTON }, "Batch.vue");
      const target = JSON.stringify({
        path: "./types",
        symbol: "ButtonProps",
        ...metadata,
      }).replaceAll("<", "\\u003c");
      const code = `<script>\n${IMPORT};\nconst examples = getDocs([${target}]);\n</script><template><div /></template>`;
      const compiler = createRegistry();

      expect(parseVueSfc(code).errors).toEqual([]);
      const result = transformVue({
        code,
        id: consumerFile,
        testOptions: {
          compiler,
          outputMode,
          failOnUnresolved: true,
        },
      });
      const parsed = parseVueSfc(result!.code);
      expect(parsed.errors).toEqual([]);
      const script = parsed.descriptor.script!.content.replace(
        /import __typescriptDocgenSchema0 from [^;]+;/,
        "",
      );
      const schema = compiler.getSchema("ButtonProps", join(root, "types.ts"));
      const examples = Function("__typescriptDocgenSchema0", `${script}\nreturn examples;`)(schema);
      expect(examples).toEqual([
        {
          ...metadata,
          docs: schema,
        },
      ]);
      expect(Object.getPrototypeOf(examples[0])).toBe(Object.prototype);
    });
  });
});

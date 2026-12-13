import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocEntry, DocgenConfig, DocProperty } from "../../src/index";

import { generateDocsFromSource } from "../../src/index";
import { createProject, normalize, writeFiles, writeProject } from "../support/project.test-utils";

/*
 * What the checker engine keeps true.
 */

type Files = Record<string, string>;

type EntryOfOptions = {
  files: Files;
  sourceFile: string;
  typeName: string;
  config?: Partial<DocgenConfig>;
};

type UnionOptions = {
  first: string;
  second: string;
  extra?: string[];
};

type RequestOptions = {
  root: string;
  file?: string;
  typeName?: string;
};

type ResolveOptions = {
  files: Files;
  specifier: string;
  importedName?: string;
};

type SchemaOfOptions = {
  files: Files;
  typeName?: string;
  config?: Partial<DocgenConfig>;
};

const REACT: Files = {
  "node_modules/react/package.json": '{ "name": "react", "types": "index.d.ts" }',
  "node_modules/react/index.d.ts": [
    "export type ReactNode = string | number | null;",
    "export interface CSSProperties { color?: string }",
    "export interface DOMAttributes<T> {",
    "  /** React children. */",
    "  children?: ReactNode;",
    "}",
    "export interface HTMLAttributes<T> extends DOMAttributes<T> {",
    "  className?: string;",
    "  style?: CSSProperties;",
    "  id?: string;",
    "}",
    "export type ElementType = 'a' | 'div';",
    "export type ComponentPropsWithoutRef<T extends ElementType> = T extends 'a' ? HTMLAttributes<HTMLAnchorElement> & { href?: string } : HTMLAttributes<HTMLDivElement>;",
  ].join("\n"),
};

const FLOATING: Files = {
  "node_modules/floating/package.json": '{ "name": "floating", "types": "index.d.ts" }',
  "node_modules/floating/index.d.ts": [
    "export interface FloatingFocusManagerProps {",
    "  context: object;",
    "  disabled?: boolean;",
    "  /** Traps focus inside. */",
    "  modal?: boolean;",
    "  order?: string[];",
    "}",
  ].join("\n"),
};

const entryOf = (options: EntryOfOptions): DocEntry | undefined => {
  const { files, sourceFile, typeName, config = {} } = options;

  const root = writeProject(files);

  return createProject(config).getSchema({
    sourceFile: join(root, sourceFile),
    typeName,
  })?.entries[0];
};

const namesOf = (entry: DocEntry | undefined) => {
  return entry?.properties.map(({ name }) => name);
};

const propertyOf = (entry: DocEntry | undefined, name: string): DocProperty | undefined => {
  return entry?.properties.find((property) => property.name === name);
};

const literals = (...values: string[]) => {
  return {
    kind: "union",
    members: values.map((value) => {
      return {
        kind: "literal",
        value,
      };
    }),
  };
};

describe("[Contracts] Engine", () => {
  describe("Computed property types", () => {
    const source = [
      "type S = 'a' | 'b' | 'c'",
      "const SIZES = { sm: 1, md: 2 } as const",
      "interface C { mode: 'x' | 'y' }",
      "export interface Target {",
      "  s: Exclude<S, 'a'>",
      "  k: keyof typeof SIZES",
      "  m: C['mode']",
      "}",
    ].join("\n");
    /*
     * `keyof typeof` has no authored member order to keep, so its literals are sorted: the checker's
     * own order follows type ids, which change between checkers.
     */
    const cases = [
      [
        "s",
        {
          kind: "reference",
          name: "Exclude",
        },
      ],
      ["k", literals("'md'", "'sm'")],
      ["m", literals("'x'", "'y'")],
    ] as const;

    it.each(cases)("Evaluates %s", (name, expected) => {
      const entry = entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "Target",
      });
      expect(propertyOf(entry, name)?.type).toMatchObject(expected);
    });
  });

  describe("A property merged from union members", () => {
    const union = (options: UnionOptions) => {
      const { first, second, extra = [] } = options;

      return [
        "type S = 'a' | 'b' | 'c'",
        ...extra,
        `type A = { v: ${first} }`,
        `type B = { v: ${second} }`,
        "export type T = A | B",
      ].join("\n");
    };
    const cases = [
      [
        "Exclude",
        union({
          first: "Exclude<S, 'a'>",
          second: "'a'",
        }),
        [
          {
            kind: "reference",
            name: "Exclude",
          },
          {
            kind: "literal",
            value: "'a'",
          },
        ],
      ],
      [
        "a local Extract",
        union({
          first: "Extract<string>",
          second: "number",
          extra: ["type Extract<V> = { wrapped: V }"],
        }),
        [
          {
            kind: "reference",
            name: "Extract",
          },
          {
            kind: "primitive",
            name: "number",
          },
        ],
      ],
      [
        "an alias of Exclude",
        union({
          first: "Rest",
          second: "'a'",
          extra: ["type Rest = Exclude<S, 'a'>"],
        }),
        [
          {
            kind: "reference",
            name: "Rest",
          },
          {
            kind: "literal",
            value: "'a'",
          },
        ],
      ],
    ] as const;

    it.each(cases)("Keeps %s among the members", (_name, source, members) => {
      const entry = entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "T",
      });
      expect(propertyOf(entry, "v")?.type).toMatchObject({
        kind: "union",
        members,
      });
    });
  });

  describe("Local types named like global utilities", () => {
    const source = [
      "type Partial<T> = { custom: T }",
      "type Omit<T, K> = { omitted: K }",
      "interface Base { a: string; b: string }",
      "export type LocalPartial = Partial<Base>",
      "export type LocalOmit = Omit<Base, 'a'>",
    ].join("\n");

    const cases: [string, string[]][] = [
      ["LocalPartial", ["custom"]],
      ["LocalOmit", ["omitted"]],
    ];

    it.each(cases)("Does not treat %s as the built-in", (typeName, expected) => {
      expect(
        namesOf(
          entryOf({
            files: { "types.ts": source },
            sourceFile: "types.ts",
            typeName,
          }),
        ),
      ).toEqual(expected);
    });
  });

  describe("Tsconfig with references", () => {
    const files: Files = {
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.app.json" }],
      }),
      "tsconfig.app.json": JSON.stringify({
        compilerOptions: {
          composite: true,
          paths: { "@shared/*": ["./src/shared/*"] },
        },
        include: ["src"],
      }),
      "src/shared/dom.ts": "export type DOMProps = { className?: string }\n",
      "src/button.ts": [
        "import type { DOMProps } from '@shared/dom'",
        "export interface ButtonProps extends DOMProps { label: string }",
      ].join("\n"),
      "src/link.ts": [
        "import type { DOMProps } from '@shared/dom'",
        "type Native<T extends 'a'> = T extends 'a' ? { href: string } : {}",
        "export type LinkProps = DOMProps & Native<'a'>",
      ].join("\n"),
    };

    it("Resolves path aliases of the referenced project for an interface", () => {
      expect(
        namesOf(
          entryOf({
            files,
            sourceFile: "src/button.ts",
            typeName: "ButtonProps",
          }),
        ),
      ).toEqual(["className", "label"]);
    });

    it("Evaluates a conditional type when the owning tsconfig is explicit", () => {
      const root = writeProject(files);
      const schema = createProject({ tsconfig: join(root, "tsconfig.app.json") }).getSchema({
        sourceFile: join(root, "src/link.ts"),
        typeName: "LinkProps",
      });
      expect(namesOf(schema?.entries[0])).toEqual(["className", "href"]);
    });

    it("Finds the owning tsconfig through references", () => {
      expect(
        namesOf(
          entryOf({
            files,
            sourceFile: "src/link.ts",
            typeName: "LinkProps",
          }),
        ),
      ).toEqual(["className", "href"]);
    });
  });

  describe("The owning tsconfig", () => {
    const nested: Files = {
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.apps.json" }],
      }),
      "tsconfig.apps.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.web.json" }],
      }),
      "tsconfig.web.json": JSON.stringify({
        compilerOptions: {
          composite: true,
          paths: { "@shared/*": ["./src/shared/*"] },
        },
        include: ["src"],
      }),
      "src/shared/dom.ts": "export type DOMProps = { className?: string }\n",
      "src/link.ts": [
        "import type { DOMProps } from '@shared/dom'",
        "type Native<T extends 'a'> = T extends 'a' ? { href: string } : {}",
        "export type LinkProps = DOMProps & Native<'a'>",
      ].join("\n"),
    };
    const request = (options: RequestOptions) => {
      const { root, file = "src/link.ts", typeName = "LinkProps" } = options;

      return {
        sourceFile: join(root, file),
        typeName,
      };
    };

    it("Is found through nested references from the nearest and an explicit tsconfig", () => {
      const root = writeProject(nested);

      for (const config of [{}, { tsconfig: join(root, "tsconfig.json") }]) {
        const schema = createProject(config).getSchema(
          request({
            root,
          }),
        );
        expect(namesOf(schema?.entries[0])).toEqual(["className", "href"]);
      }
    });

    it("Is tracked along with the configs searched on the way", () => {
      const root = writeProject(nested);
      const records = createProject().getSchemaBuildResult(
        request({
          root,
        }),
      )?.dependencies;
      expect(records).toEqual(
        expect.arrayContaining(
          ["tsconfig.json", "tsconfig.apps.json", "tsconfig.web.json"].map((file) =>
            normalize(join(root, file)),
          ),
        ),
      );
    });

    it("Is found for a file created after the configs were read", () => {
      const root = writeProject(nested);
      const project = createProject();
      expect(
        project.getSchema(
          request({
            root,
          }),
        ),
      ).toBeDefined();

      const created = join(root, "src/created.ts");
      writeFileSync(
        created,
        "import type { DOMProps } from '@shared/dom'\nexport type Created = DOMProps & { own: string }\n",
      );
      project.refreshFile(created);
      const schema = project.getSchema(
        request({
          root,
          file: "src/created.ts",
          typeName: "Created",
        }),
      );
      expect(namesOf(schema?.entries[0])).toEqual(["className", "own"]);
    });

    it("Stays the nearest one for a file no project lists", () => {
      const root = writeProject({
        ...nested,
        "outside.ts": "export interface Outside { own: string }\n",
      });
      const schema = createProject().getSchema(
        request({
          root,
          file: "outside.ts",
          typeName: "Outside",
        }),
      );
      expect(namesOf(schema?.entries[0])).toEqual(["own"]);
    });
  });

  describe("Imports resolved by the checker", () => {
    const resolve = (options: ResolveOptions) => {
      const { files, specifier, importedName = "Foo" } = options;

      const root = writeProject({
        ...files,
        "consumer.ts": "export interface Consumer {}\n",
      });
      const fromFile = join(root, "consumer.ts");
      const path = (file: string) => {
        return normalize(join(root, file));
      };

      return {
        path,
        resolved: createProject().resolveImportedType({
          specifier,
          importedName,
          fromFile,
        }),
      };
    };

    it("Lists every file a re-export chain passes through", () => {
      const { resolved, path } = resolve({
        files: {
          "foo.ts": "export interface Foo { foo: string }\n",
          "named.ts": "export type { Foo } from './foo'\n",
          "star.ts": "export * from './named'\n",
          "barrel.ts": "export * from './star'\n",
        },
        specifier: "./barrel",
      });
      expect(resolved).toMatchObject({
        status: "resolved",
        filePath: path("foo.ts"),
      });
      expect(new Set(resolved.deps)).toEqual(
        new Set(["barrel.ts", "star.ts", "named.ts", "foo.ts"].map(path)),
      );
    });

    it("Offers the paths where a missing module could appear", () => {
      const { resolved, path } = resolve({
        files: {},
        specifier: "./missing",
      });
      expect(resolved.status).toBe("moduleUnresolved");
      expect(resolved.deps).toEqual(
        expect.arrayContaining(["missing.ts", "missing.tsx", "missing/index.ts"].map(path)),
      );
    });

    it("Does not watch installed packages for a missing one", () => {
      const { resolved } = resolve({
        files: {},
        specifier: "not-installed",
      });
      expect(resolved.status).toBe("moduleUnresolved");
      expect(resolved.deps.filter((file) => file.includes("node_modules"))).toEqual([]);
    });

    it("Does not take a value for an exported type", () => {
      const { resolved, path } = resolve({
        files: { "foo.ts": "export const Foo = 1\n" },
        specifier: "./foo",
      });
      expect(resolved).toEqual({
        status: "symbolUnexported",
        deps: [path("foo.ts")],
      });
    });

    it("Goes into packages only when external types resolve", () => {
      const files = { ...FLOATING };
      const name = "FloatingFocusManagerProps";
      expect(
        resolve({
          files,
          specifier: "floating",
          importedName: name,
        }).resolved.status,
      ).toBe("symbolUnexported");

      const root = writeProject({
        ...files,
        "consumer.ts": "export interface Consumer {}\n",
      });
      const project = createProject({ externalTypes: "resolve" });
      expect(
        project.resolveImportedType({
          specifier: "floating",
          importedName: name,
          fromFile: join(root, "consumer.ts"),
        }),
      ).toMatchObject({
        status: "resolved",
        typeName: name,
      });
    });

    it("Does not make a consumer that is not TypeScript part of the program", () => {
      const root = writeProject({
        "foo.ts": "export interface Foo { foo: string }\n",
        "consumer.vue": "<script setup lang='ts'></script>\n",
      });
      const project = createProject();
      expect(
        project.resolveImportedType({
          specifier: "./foo",
          importedName: "Foo",
          fromFile: join(root, "consumer.vue"),
        }).status,
      ).toBe("resolved");
      expect(project.getDiagnostics()).toEqual([]);
    });
  });

  describe("Recovery", () => {
    const importing = "import type { Base } from './base'\n";

    it.each([
      ["a parent", `${importing}export interface Target extends Base { own: string }\n`],
      ["an intersection member", `${importing}export type Target = Base & { own: string }\n`],
    ])("Picks up %s when its missing file appears", (_, source) => {
      const root = writeProject({ "target.ts": source });
      const project = createProject();
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      const before = project.getSchemaBuildResult(request);
      expect(namesOf(before?.schema?.entries[0])).toEqual(["own"]);
      expect(before?.diagnostics.map(({ code }) => code)).toEqual(["module-resolution-failed"]);

      const created = join(root, "base.ts");
      writeFileSync(created, "export interface Base { base: string }\n");
      expect(project.refreshFile(created).affectedKeys).toContain(
        project.getTypeKey({
          filePath: request.sourceFile,
          typeName: "Target",
        }),
      );
      const after = project.getSchemaBuildResult(request);
      expect(namesOf(after?.schema?.entries[0])).toEqual(["base", "own"]);
      expect(after?.diagnostics).toEqual([]);
    });

    it("Picks up a directory index and a name the module starts to export", () => {
      const root = writeProject({
        "exists.ts": "export interface Other { other: string }\n",
        "target.ts": [
          "import type { Base } from './dir'",
          "import type { Later } from './exists'",
          "export type Target = Base & Later & { own: string }",
        ].join("\n"),
      });
      const project = createProject();
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      expect(namesOf(project.getSchema(request)?.entries[0])).toEqual(["own"]);

      mkdirSync(join(root, "dir"));
      const index = join(root, "dir/index.ts");
      writeFileSync(index, "export interface Base { base: string }\n");
      project.refreshFile(index);
      expect(namesOf(project.getSchema(request)?.entries[0])).toEqual(["base", "own"]);

      const exists = join(root, "exists.ts");
      writeFileSync(exists, "export interface Later { later: string }\n");
      project.refreshFile(exists);
      expect(namesOf(project.getSchema(request)?.entries[0])).toEqual(["base", "later", "own"]);
    });

    it("Follows a file that is removed and restored", () => {
      const root = writeProject({
        "b1.ts": "export interface B { first: string }\n",
        "barrel.ts": "export type { B } from './b1'\n",
        "target.ts": "import type { B } from './barrel'\nexport interface Target { b: B }\n",
      });
      const project = createProject();
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      const barrel = join(root, "barrel.ts");
      const related = () => {
        return project.getSchema(request)?.related?.map(({ name }) => name);
      };
      expect(related()).toEqual(["B"]);

      unlinkSync(barrel);
      project.refreshFile(barrel);
      expect(related()).toEqual([]);
      expect(project.getSchemaBuildResult(request)?.diagnostics.map(({ code }) => code)).toEqual([
        "module-resolution-failed",
      ]);

      writeFileSync(barrel, "export type { B } from './b1'\n");
      project.refreshFile(barrel);
      expect(related()).toEqual(["B"]);
      expect(project.getSchemaBuildResult(request)?.diagnostics).toEqual([]);
    });

    it("Reports a property type from a missing module, through a namespace too", () => {
      const root = writeProject({
        "target.ts": [
          "import type { Lost } from './lost'",
          "import type * as Space from './space'",
          "export interface Target { first: Lost; second: Space.Member }",
        ].join("\n"),
      });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      });
      expect(result?.diagnostics.map(({ specifier }) => specifier).sort()).toEqual([
        "./lost",
        "./space",
      ]);
      expect(namesOf(result?.schema?.entries[0])).toEqual(["first", "second"]);
    });
  });

  describe("Syntax errors", () => {
    /* TypeScript recovers from this one and still sees both members. */
    const BROKEN = "export interface Broken { a: string b: number }\n";

    it("Rejects the documented file with the same code", () => {
      const root = writeProject({ "target.ts": BROKEN });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "target.ts"),
        typeName: "Broken",
      });
      expect(result?.schema).toBeUndefined();
      expect(result?.diagnostics).toEqual([
        expect.objectContaining({
          code: "source-parse-failed",
          filePath: normalize(join(root, "target.ts")),
        }),
      ]);
    });

    it("Does not resolve an imported type from a broken file", () => {
      const root = writeProject({
        "broken.ts": BROKEN,
        "barrel.ts": "export type { Broken } from './broken'\n",
        "consumer.ts": "export interface Consumer {}\n",
      });
      const project = createProject();
      expect(
        project.resolveImportedType({
          specifier: "./barrel",
          importedName: "Broken",
          fromFile: join(root, "consumer.ts"),
        }).status,
      ).toBe("symbolUnexported");
      expect(project.getDiagnostics()).toEqual([
        expect.objectContaining({
          code: "source-parse-failed",
          filePath: normalize(join(root, "broken.ts")),
        }),
      ]);

      writeFileSync(join(root, "broken.ts"), "export interface Broken { a: string; b: number }\n");
      project.refreshFile(join(root, "broken.ts"));
      expect(project.getDiagnostics()).toEqual([]);
    });

    it("Keeps what can be read from a related type and reports its file", () => {
      const root = writeProject({
        "broken.ts": BROKEN,
        "target.ts":
          "import type { Broken } from './broken'\nexport interface Target { broken: Broken }\n",
      });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      });
      expect(namesOf(result?.schema?.related?.[0])).toEqual(["a", "b"]);
      expect(result?.diagnostics).toEqual([
        expect.objectContaining({
          code: "source-parse-failed",
          filePath: normalize(join(root, "broken.ts")),
        }),
      ]);
    });

    it.each([
      ["extends", "export interface Target extends Broken { own: string }"],
      ["an intersection", "export type Target = Broken & { own: string }"],
    ])("Keeps what can be read through %s and reports the broken file", (_name, declaration) => {
      const root = writeProject({
        "broken.ts": BROKEN,
        "target.ts": `import type { Broken } from './broken'\n${declaration}\n`,
      });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      });
      expect(namesOf(result?.schema?.entries[0])).toEqual(["a", "b", "own"]);
      expect(result?.diagnostics).toEqual([
        expect.objectContaining({
          code: "source-parse-failed",
          filePath: normalize(join(root, "broken.ts")),
        }),
      ]);
    });
  });

  describe("What TypeScript parses without a syntax error", () => {
    it.each([
      ["an empty type parameter list", "export interface Target<> { own: string }", ["own"]],
      ["a numeric enum member", "export enum Target { 1 }", ["1"]],
      ["a repeated modifier", "export interface Target { readonly readonly own: string }", ["own"]],
    ])("Documents %s: only the type checker objects to it", (_name, source, names) => {
      const root = writeProject({ "types.ts": source });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      });
      expect(result?.diagnostics).toEqual([]);
      expect(namesOf(result?.schema?.entries[0])).toEqual(names);
    });
  });

  describe("Re-exports and default exports", () => {
    const files: Files = {
      "foo.ts": [
        "export interface Foo { foo: string }",
        "interface Hidden { hidden: string }",
        "export type { Hidden as Public }",
      ].join("\n"),
      "star.ts": "export * from './foo'\n",
      "renamed.ts": "export type { Foo as Renamed } from './foo'\n",
      "default-decl.ts": "export default interface Declared { declared: string }\n",
      "default-name.ts": "interface Named { named: string }\nexport type { Named as default }\n",
      "default-reexport.ts": "export { default as Forwarded } from './default-decl'\n",
      "consumer.ts": "export interface Consumer {}\n",
    };

    it.each([
      ["./star", "Foo", "foo.ts", "Foo"],
      ["./renamed", "Renamed", "foo.ts", "Foo"],
      ["./foo", "Public", "foo.ts", "Hidden"],
      ["./default-decl", "default", "default-decl.ts", "Declared"],
      ["./default-name", "default", "default-name.ts", "Named"],
      ["./default-reexport", "Forwarded", "default-decl.ts", "Declared"],
    ])("Resolves %s#%s to its declaration", (specifier, importedName, file, typeName) => {
      const root = writeProject(files);
      const resolved = createProject().resolveImportedType({
        specifier,
        importedName,
        fromFile: join(root, "consumer.ts"),
      });
      expect(resolved).toMatchObject({
        status: "resolved",
        filePath: normalize(join(root, file)),
        typeName,
      });
    });

    it("Does not expose a declaration under a name it is not exported as", () => {
      const root = writeProject(files);
      const fromFile = join(root, "consumer.ts");

      const project = createProject();

      for (const importedName of ["Hidden", "Missing"]) {
        expect(
          project.resolveImportedType({
            specifier: "./foo",
            importedName,
            fromFile,
          }),
        ).toMatchObject({
          status: "symbolUnexported",
          deps: [normalize(join(root, "foo.ts"))],
        });
      }
    });

    it("Documents default-imported and renamed parents", () => {
      const entry = entryOf({
        files: {
          ...files,
          "target.ts": [
            "import type Declared from './default-decl'",
            "import type { Renamed } from './renamed'",
            "export interface Target extends Declared, Renamed { own: string }",
          ].join("\n"),
        },
        sourceFile: "target.ts",
        typeName: "Target",
      });
      expect(namesOf(entry)).toEqual(["declared", "foo", "own"]);
    });
  });

  describe("Hidden declarations", () => {
    const source = [
      "interface Parent { parent: string }",
      "interface Nested { nested: string }",
      "export interface Target extends Parent { value: Nested }",
      "export namespace Space { export interface Inner { inner: string } }",
      "export type FromSpace = Space.Inner",
    ].join("\n");

    it("Documents a non-exported parent and a non-exported related type", () => {
      const root = writeProject({ "types.ts": source });
      const schema = createProject().getSchema({
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      });
      expect(namesOf(schema?.entries[0])).toEqual(["parent", "value"]);
      expect(schema?.related?.map(({ name }) => name)).toEqual(["Nested"]);
    });

    it("Documents a namespace member through an alias", () => {
      expect(
        namesOf(
          entryOf({
            files: { "types.ts": source },
            sourceFile: "types.ts",
            typeName: "FromSpace",
          }),
        ),
      ).toEqual(["inner"]);
    });
  });

  describe("A file that affects the result only through a conditional type", () => {
    it("Rebuilds the dependent schema when only the condition changes", () => {
      const root = writeProject({
        "flag.ts": "export type Flag = true\n",
        "shapes.ts": "export type On = { on: string }\nexport type Off = { off: string }\n",
        "select.ts": [
          "import type { Flag } from './flag'",
          "import type { On, Off } from './shapes'",
          "export type Select = Flag extends true ? On : Off",
        ].join("\n"),
        "target.ts":
          "import type { Select } from './select'\nexport type Target = Select & { own: string }\n",
      });
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      const flag = join(root, "flag.ts");
      const project = createProject();
      const key = project.getTypeKey({
        filePath: request.sourceFile,
        typeName: "Target",
      });
      project.getSchema(request);

      writeFileSync(flag, "export type Flag = false\n");
      expect(project.refreshFile(flag).affectedKeys).toContain(key);
      expect(namesOf(project.getSchema(request)?.entries[0])).toEqual(["off", "own"]);
    });
  });

  describe("The files a schema depends on", () => {
    const tsconfig = JSON.stringify({ include: ["src"] });
    const IMPORTED =
      "import type { T } from './barrel'\nexport interface Target extends T { own: string }\n";
    const NAMED = (name: string) => {
      return `export interface T { ${name}: string }\n`;
    };
    const setup = (files: Files) => {
      const root = writeProject({
        "tsconfig.json": tsconfig,
        ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`src/${file}`, text])),
      });
      const sourceFile = join(root, "src", "target.ts");
      const project = createProject();
      const edit = (file: string, text: string | null) => {
        const path = join(root, file);

        if (text === null) {
          unlinkSync(path);
        } else {
          writeFiles(root, { [file]: text });
        }

        return project.refreshFile(path);
      };
      const schema = () => {
        return project.getSchema({
          sourceFile,
          typeName: "Target",
        });
      };

      return {
        project,
        edit,
        key: project.getTypeKey({
          filePath: sourceFile,
          typeName: "Target",
        }),
        schema,
        names: () => {
          return namesOf(schema()?.entries[0]);
        },
      };
    };

    it.each<[string, Files, [string, string | null][], string[]]>([
      [
        "an export * on the way to the type",
        {
          "target.ts": IMPORTED,
          "barrel.ts": "export * from './mid'\n",
          "mid.ts": "export * from './first'\n",
          "first.ts": NAMED("first"),
          "second.ts": NAMED("second"),
        },
        [["src/mid.ts", "export * from './second'\n"]],
        ["second", "own"],
      ],
      [
        "an export * behind a namespace import",
        {
          "target.ts":
            "import type * as Space from './barrel'\nexport interface Target extends Space.T { own: string }\n",
          "barrel.ts": "export * from './mid'\n",
          "mid.ts": "export * from './first'\n",
          "first.ts": NAMED("first"),
          "second.ts": NAMED("second"),
        },
        [["src/mid.ts", "export * from './second'\n"]],
        ["second", "own"],
      ],
      [
        "a renamed re-export",
        {
          "target.ts": IMPORTED,
          "barrel.ts": "export type { Impl as T } from './first'\n",
          "first.ts": "export interface Impl { first: string }\n",
        },
        [["src/first.ts", "export interface Impl { changed: string }\n"]],
        ["changed", "own"],
      ],
      [
        "an import type",
        {
          "target.ts": "export type Target = import('./first').T & { own: string }\n",
          "first.ts": NAMED("first"),
        },
        [["src/first.ts", NAMED("changed")]],
        ["changed", "own"],
      ],
      [
        "an import type of a module created later",
        { "target.ts": "export type Target = import('./first').T & { own: string }\n" },
        [["src/first.ts", NAMED("created")]],
        ["created", "own"],
      ],
      [
        "the body behind an inferred return type",
        {
          "target.ts":
            "import { make } from './make'\nexport type Target = ReturnType<typeof make> & { own: string }\n",
          "make.ts": "import { helper } from './helper'\nexport const make = () => helper()\n",
          "helper.ts": "export const helper = () => ({ first: '' })\n",
        },
        [["src/helper.ts", "export const helper = () => ({ changed: '' })\n"]],
        ["changed", "own"],
      ],
      [
        "a module that starts to export the name",
        {
          "target.ts": IMPORTED,
          "barrel.ts": "export * from './first'\n",
          "first.ts": "export interface Other { other: string }\n",
        },
        [["src/first.ts", NAMED("exported")]],
        ["exported", "own"],
      ],
      [
        "a type removed and restored",
        {
          "target.ts": IMPORTED,
          "barrel.ts": "export * from './first'\n",
          "first.ts": NAMED("first"),
        },
        [
          ["src/first.ts", "export {}\n"],
          ["src/first.ts", NAMED("restored")],
        ],
        ["restored", "own"],
      ],
      [
        "a barrel deleted and restored",
        {
          "target.ts": IMPORTED,
          "barrel.ts": "export * from './first'\n",
          "first.ts": NAMED("first"),
        },
        [
          ["src/barrel.ts", null],
          ["src/barrel.ts", "export * from './first'\n"],
        ],
        ["first", "own"],
      ],
      [
        "an ambient file that starts to declare a missing parent",
        {
          "target.ts": "export interface Target extends Late { own: string }\n",
          "globals.d.ts": "declare global { interface Other { other: string } }\nexport {}\n",
        },
        [["src/globals.d.ts", "declare global { interface Late { late: string } }\nexport {}\n"]],
        ["late", "own"],
      ],
    ])("Follows %s", (_name, files, edits, expected) => {
      const { edit, key, names } = setup(files);
      names();

      for (const [file, text] of edits) {
        expect(edit(file, text).affectedKeys).toContain(key);
      }

      expect(names()).toEqual(expected);
    });

    /* A rebuilt schema is a new object; a cached one is returned as it was. */
    it("Rebuilds a schema but does not report it when the change does not show", () => {
      const { edit, key, schema } = setup({
        "target.ts": IMPORTED,
        "barrel.ts": NAMED("first"),
      });
      const before = schema();
      const refresh = edit("src/barrel.ts", `${NAMED("first")}export type Unrelated = string\n`);
      expect(schema()).not.toBe(before);
      expect(schema()).toEqual(before);
      expect(refresh.affectedKeys).not.toContain(key);
    });

    it("Does not rebuild a schema for a sibling the barrel only passes through", () => {
      const { edit, key, schema } = setup({
        "target.ts": IMPORTED,
        "barrel.ts": "export * from './first'\nexport * from './sibling'\n",
        "first.ts": NAMED("first"),
        "sibling.ts": "export interface Sibling { sibling: string }\n",
      });
      const before = schema();
      edit("src/sibling.ts", "export interface Sibling { changed: string }\n");
      expect(schema()).toBe(before);
      expect(edit("src/first.ts", NAMED("changed")).affectedKeys).toContain(key);
    });

    it("Rebuilds everything for an ambient file but reports what it changed", () => {
      const { project, edit, key, names, schema } = setup({
        "target.ts": "export interface Target extends Late { own: string }\n",
        "other.ts": "export interface Other { other: string }\n",
      });
      const before = schema();
      const root = key.slice(key.indexOf(":") + 1, key.indexOf("/target.ts"));
      const other = {
        sourceFile: `${root}/other.ts`,
        typeName: "Other",
      };
      const otherBefore = project.getSchema(other);

      const refresh = edit(
        "src/created.ts",
        "declare global { interface Late { late: string } }\nexport {}\n",
      );
      expect(schema()).not.toBe(before);
      expect(project.getSchema(other)).not.toBe(otherBefore);
      expect(refresh.affectedKeys).toEqual([key]);
      expect(names()).toEqual(["late", "own"]);
    });

    it.each([
      [
        "outside the project",
        "scripts/tool.ts",
        "declare global { interface Late {} }\nexport {}\n",
      ],
      ["without declarations", "src/created.ts", "// nothing yet\nexport {}\n"],
      ["that TypeScript does not read", "src/styles.css", ".a { color: red }\n"],
    ])("Leaves schemas alone for a new file %s", (_name, file, text) => {
      const { edit, schema } = setup({ "target.ts": "export interface Target { own: string }\n" });
      const before = schema();
      const refresh = edit(file, text);
      expect(schema()).toBe(before);
      expect(refresh.affectedKeys).toEqual([]);
    });
  });

  describe("Ambient declarations", () => {
    const tsconfig = JSON.stringify({ include: ["**/*"] });
    const cases: [string, Files, string, string[]][] = [
      [
        "a parent from declare global",
        {
          "globals.d.ts": "declare global { interface Theme { primary: string } }\nexport {}\n",
          "types.ts": "export interface Target extends Theme { own: string }\n",
        },
        "primary",
        ["primary", "own"],
      ],
      [
        "a parent from declare module",
        {
          "ambient.d.ts": "declare module 'virtual-pkg' { export interface Ext { ext: string } }\n",
          "types.ts":
            "import type { Ext } from 'virtual-pkg'\nexport interface Target extends Ext { own: string }\n",
        },
        "ext",
        ["ext", "own"],
      ],
      [
        "a module augmentation",
        {
          "types.ts": "export interface Target { own: string }\n",
          "augment.ts":
            "declare module './types' { interface Target { added: string } }\nexport {}\n",
        },
        "added",
        ["own", "added"],
      ],
    ];

    it.each(cases)("Sees %s", (_name, files, _added, expected) => {
      const entry = entryOf({
        files: {
          "tsconfig.json": tsconfig,
          ...files,
        },
        sourceFile: "types.ts",
        typeName: "Target",
      });
      expect(namesOf(entry)).toEqual(expect.arrayContaining(expected));
    });

    it("Rebuilds a schema when an augmentation changes or disappears", () => {
      const augmentation = (name: string) => {
        return `declare module './types' { interface Target { ${name}: string } }
export {}
`;
      };
      const root = writeProject({
        "tsconfig.json": tsconfig,
        "types.ts": "export interface Target { own: string }\n",
        "augment.ts": augmentation("added"),
      });
      const request = {
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      };
      const augment = join(root, "augment.ts");
      const project = createProject();
      const names = () => {
        return namesOf(project.getSchema(request)?.entries[0]);
      };
      expect(names()).toContain("added");

      writeFileSync(augment, augmentation("changed"));
      project.refreshFile(augment);
      expect(names()).toContain("changed");

      unlinkSync(augment);
      project.refreshFile(augment);
      expect(names()).toEqual(["own"]);
    });

    it.each([
      [
        "declare global",
        "export interface Target extends NewGlobal { own: string }\n",
        "declare global { interface NewGlobal { added: string } }\nexport {}\n",
      ],
      [
        "module augmentation",
        "export interface Target { own: string }\n",
        "declare module './types' { interface Target { added: string } }\nexport {}\n",
      ],
    ])("Sees a %s file created after the first schema", (_name, types, created) => {
      const root = writeProject({
        "tsconfig.json": tsconfig,
        "types.ts": types,
      });
      const request = {
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      };
      const project = createProject();
      expect(namesOf(project.getSchema(request)?.entries[0])).toEqual(["own"]);

      writeFiles(root, { "created.ts": created });
      project.refreshFile(join(root, "created.ts"));
      expect(namesOf(project.getSchema(request)?.entries[0])).toContain("added");
    });
  });

  describe("Property order and inherited in propFilter", () => {
    const source = [
      "interface GrandParent { grand: string }",
      "interface Parent extends GrandParent { parent: string }",
      "export interface Target extends Parent { own: string }",
    ].join("\n");
    it("Reports parents as inherited and lists them first", () => {
      const seen: [string, boolean][] = [];
      const entry = entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "Target",
        config: {
          propFilter: (prop, context) => {
            seen.push([prop.name, context.inherited]);

            return true;
          },
        },
      });
      expect(namesOf(entry)).toEqual(["grand", "parent", "own"]);
      expect(new Map(seen)).toEqual(
        new Map([
          ["grand", true],
          ["parent", true],
          ["own", false],
        ]),
      );
    });

    it("Keeps the declaration order of intersection members", () => {
      const entry = entryOf({
        files: {
          "types.ts": [
            "type A = { a: string; z: string }",
            "type B = { m: string; b: string }",
            "type Native<T extends 'x'> = T extends 'x' ? B : never",
            "export type Target = A & Native<'x'> & { own: string }",
          ].join("\n"),
        },
        sourceFile: "types.ts",
        typeName: "Target",
      });
      expect(namesOf(entry)).toEqual(["a", "z", "m", "b", "own"]);
    });
  });

  describe("Symbol-keyed properties", () => {
    const source = [
      "declare const key: unique symbol",
      "export interface Iface { [Symbol.iterator](): Iterator<string>; [key]: string; size: number }",
      "export type Literal = { [Symbol.iterator](): Iterator<string>; [key]: string; size: number }",
      "export interface Nested { value: { [key]: string } }",
    ].join("\n");
    /* The checker lists late-bound members after the others, so the order is not asserted here. */
    const names = ["[Symbol.iterator]", "[key]", "size"];

    it.each(["Iface", "Literal"])(
      "Are named as authored in %s and are not inherited",
      (typeName) => {
        const seen: [string, boolean][] = [];
        const entry = entryOf({
          files: { "types.ts": source },
          sourceFile: "types.ts",
          typeName,
          config: {
            propFilter: (prop, context) => {
              seen.push([prop.name, context.inherited]);

              return true;
            },
          },
        });
        expect(namesOf(entry)?.toSorted()).toEqual(names.toSorted());
        expect(new Map(seen)).toEqual(new Map(names.map((name) => [name, false])));
      },
    );

    it("Are named as authored in a nested object", () => {
      const type = propertyOf(
        entryOf({
          files: { "types.ts": source },
          sourceFile: "types.ts",
          typeName: "Nested",
        }),
        "value",
      )?.type;
      expect(type).toMatchObject({
        kind: "object",
        properties: [{ name: "[key]" }],
      });
    });
  });

  describe("A schema rebuilt by an empty refresh", () => {
    const rebuild = (typeName: string) => {
      const root = writeProject({
        "shared.ts": "export type Shared = { shared: string }\n",
        "types.ts": [
          "import type { Shared } from './shared'",
          "export type Second = Shared & { second: string; common: string; kind: 'second' }",
          "export type First = Shared & { first: string; common: string }",
          "declare function createSecond(): Second",
          "declare function createEither(): First | Second",
          /* Building this one first gives Second the lower type id on the first checker only. */
          "export type OnlySecond = ReturnType<typeof createSecond>",
          "export type Either = First | Second",
          "export type CheckerEither = ReturnType<typeof createEither>",
          "export interface Plain extends Shared { plain: string }",
          /* OnlySecond creates the literal 'second' first on the first checker only. */
          "declare function createLiterals(): Shared & { value: Exclude<'first' | 'second' | 'x', 'x'> }",
          "export type Literals = ReturnType<typeof createLiterals>",
          "export type Mapped = Shared & Omit<{ first: string; second: string; x: string }, 'x'>",
        ].join("\n"),
      });
      const sourceFile = join(root, "types.ts");
      const project = createProject();
      project.getSchema({
        sourceFile,
        typeName: "OnlySecond",
      });
      const before = project.getSchema({
        sourceFile,
        typeName,
      });
      project.refreshFile(join(root, "shared.ts"));

      return {
        before,
        after: project.getSchema({
          sourceFile,
          typeName,
        }),
      };
    };

    it("Does not change a plain interface", () => {
      const { before, after } = rebuild("Plain");
      expect(after).not.toBe(before);
      expect(after).toEqual(before);
    });

    it("Keeps the property order of a union the checker evaluated", () => {
      const { before, after } = rebuild("CheckerEither");
      expect(namesOf(after?.entries[0])).toEqual(namesOf(before?.entries[0]));
    });

    it("Keeps the source of a property merged from union members", () => {
      const { before, after } = rebuild("Either");
      expect(after).toEqual(before);
    });

    it.each(["Literals", "Mapped"])(
      "Does not change %s, which depends on literal type ids",
      (name) => {
        const { before, after } = rebuild(name);
        expect(after).not.toBe(before);
        expect(after).toEqual(before);
      },
    );
  });

  describe("Types from the freyr component library", () => {
    describe("SpoilerButtonVariant: alias of Extract", () => {
      const files: Files = {
        "typography.ts":
          "export type TypographyVariant = 'title-l' | 'body-l-regular' | 'body-m-regular'\n",
        "spoiler.ts": [
          "import type { TypographyVariant } from './typography'",
          "export type SpoilerButtonVariant = Extract<TypographyVariant, 'body-l-regular' | 'body-m-regular'>",
          "export interface SpoilerProps { buttonVariant?: SpoilerButtonVariant }",
        ].join("\n"),
      };
      const variants = literals("'body-l-regular'", "'body-m-regular'");

      it("Evaluates the alias as a target and in a related entry", () => {
        const root = writeProject(files);
        const project = createProject();
        const sourceFile = join(root, "spoiler.ts");
        expect(
          project.getSchema({
            sourceFile,
            typeName: "SpoilerButtonVariant",
          })?.entries[0].type,
        ).toMatchObject(variants);
        expect(
          project
            .getSchema({
              sourceFile,
              typeName: "SpoilerProps",
            })
            ?.related?.find(({ name }) => name === "SpoilerButtonVariant")?.type,
        ).toMatchObject(variants);
      });
    });

    describe("FlexProps.children: project property that also exists in a package", () => {
      const files: Files = {
        ...REACT,
        "flex.ts": [
          "import type { ElementType, HTMLAttributes, ReactNode, ComponentPropsWithoutRef } from 'react'",
          "type DOMProps = {",
          "  /** Project style. */",
          "  style?: object",
          "}",
          "type GapProps = { gap: string; rowGap?: never } | { gap?: never; rowGap?: string }",
          "export type FlexBaseProps = DOMProps & HTMLAttributes<HTMLElement> & GapProps & {",
          "  /** Flex content. */",
          "  children: ReactNode",
          "  direction?: 'row' | 'column'",
          "}",
          "type Polymorphic<Base extends object, T extends ElementType = ElementType> = Base & { as?: T } & Omit<ComponentPropsWithoutRef<T>, keyof Base | 'as'>",
          "export type FlexProps<T extends ElementType = ElementType> = Polymorphic<FlexBaseProps, T>",
        ].join("\n"),
      };

      it.each(["FlexBaseProps", "FlexProps"])("Keeps children of %s with project JSDoc", (name) => {
        const children = propertyOf(
          entryOf({
            files,
            sourceFile: "flex.ts",
            typeName: name,
          }),
          "children",
        );
        expect(children).toMatchObject({
          description: "Flex content.",
          optional: false,
        });
      });

      it.each(["FlexBaseProps", "FlexProps"])("Hides package-only props of %s", (name) => {
        const names = namesOf(
          entryOf({
            files,
            sourceFile: "flex.ts",
            typeName: name,
          }),
        );
        expect(names).toEqual(expect.arrayContaining(["direction", "gap", "rowGap"]));
        expect(names).not.toContain("id");
      });
    });

    describe("AspectRatioProps: documentation with two parents", () => {
      const source = [
        "import type * as React from 'react'",
        "type DOMProps = {",
        "  /** Project style. */",
        "  style?: React.CSSProperties",
        "  /** Project class. */",
        "  className?: string",
        "}",
        "export interface AspectRatioProps extends React.HTMLAttributes<HTMLDivElement>, DOMProps {",
        "  /** Stretch mode. */",
        "  mode?: 'stretch' | 'none'",
        "}",
      ].join("\n");
      const expectProjectDocs = (entry: DocEntry | undefined) => {
        expect(propertyOf(entry, "mode")?.description).toBe("Stretch mode.");
        expect(propertyOf(entry, "style")?.description).toBe("Project style.");
        expect(propertyOf(entry, "className")?.description).toBe("Project class.");
        expect(namesOf(entry)).not.toContain("id");
      };

      it("Takes the project JSDoc", () => {
        expectProjectDocs(
          entryOf({
            files: {
              ...REACT,
              "ratio.ts": source,
            },
            sourceFile: "ratio.ts",
            typeName: "AspectRatioProps",
          }),
        );
      });
    });

    describe("SelectItem: union of objects with different keys", () => {
      const files: Files = {
        "base.ts": [
          "type DOMProps = { style?: object; className?: string }",
          "export type SelectBaseOption = DOMProps & {",
          "  /** Option value. */",
          "  value: string",
          "  disabled?: boolean",
          "}",
          "export type SelectBaseOptionGroup = DOMProps & {",
          "  /** Group title. */",
          "  title: string",
          "}",
        ].join("\n"),
        "single.ts": [
          "import type { SelectBaseOption, SelectBaseOptionGroup } from './base'",
          "export type SelectOption = SelectBaseOption & { label?: string }",
          "export type SelectOptionGroup = SelectBaseOptionGroup & { options: SelectOption[] }",
        ].join("\n"),
        "multiple.ts": [
          "import type { SelectBaseOption, SelectBaseOptionGroup } from './base'",
          "export type SelectMultipleOption = SelectBaseOption & { label?: string }",
          "export type SelectMultipleOptionGroup = SelectBaseOptionGroup & { options: SelectMultipleOption[] }",
        ].join("\n"),
        "items.ts": [
          "import type { SelectOption, SelectOptionGroup } from './single'",
          "import type { SelectMultipleOption, SelectMultipleOptionGroup } from './multiple'",
          "export type SelectItem = SelectOption | SelectOptionGroup | SelectMultipleOption | SelectMultipleOptionGroup",
        ].join("\n"),
      };

      it.each(["value", "title", "options"])(
        "Marks %s as optional because a member lacks it",
        (name) => {
          expect(
            propertyOf(
              entryOf({
                files,
                sourceFile: "items.ts",
                typeName: "SelectItem",
              }),
              name,
            )?.optional,
          ).toBe(true);
        },
      );

      it("Keeps a property present in every member required", () => {
        const entry = entryOf({
          files: {
            "types.ts": "export type Either = { a: string; b: string } | { a: string; c: string }",
          },
          sourceFile: "types.ts",
          typeName: "Either",
        });
        expect(propertyOf(entry, "a")?.optional).toBe(false);
      });
    });

    describe("ContentFocusManagerProps: table of package props only", () => {
      const source = [
        "import type { FloatingFocusManagerProps } from 'floating'",
        "export type PopoverContentFocusManagerProps = Partial<Omit<FloatingFocusManagerProps, 'context' | 'disabled'>>",
      ].join("\n");
      const expectResolved = (entry: DocEntry | undefined) => {
        expect(namesOf(entry)).toEqual(["modal", "order"]);
        expect(propertyOf(entry, "modal")).toMatchObject({
          description: "Traps focus inside.",
          optional: true,
        });
      };
      it("Hides package props by default and reports no diagnostics", () => {
        const root = writeProject({
          ...FLOATING,
          "popover.ts": source,
        });
        const result = createProject().getSchemaBuildResult({
          sourceFile: join(root, "popover.ts"),
          typeName: "PopoverContentFocusManagerProps",
        });
        expect(result?.schema?.entries[0].name).toBe("PopoverContentFocusManagerProps");
        expect(namesOf(result?.schema?.entries[0])).toEqual([]);
        expect(result?.diagnostics).toEqual([]);
      });

      it("Shows them when external types resolve", () => {
        expectResolved(
          entryOf({
            files: {
              ...FLOATING,
              "popover.ts": source,
            },
            sourceFile: "popover.ts",
            typeName: "PopoverContentFocusManagerProps",
            config: { externalTypes: "resolve" },
          }),
        );
      });
    });
  });

  describe("JSDoc on the same line as the previous token", () => {
    const source = [
      "export interface SameLine { /** Same line. */ a: string }",
      "export interface NextLine {",
      "  /** Next line. */",
      "  a: string",
      "}",
    ].join("\n");

    it("Reads JSDoc on its own line", () => {
      const entry = entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "NextLine",
      });
      expect(propertyOf(entry, "a")?.description).toBe("Next line.");
    });

    it("Follows TypeScript: a comment on the line of the previous token is not attached", () => {
      const entry = entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "SameLine",
      });
      expect(propertyOf(entry, "a")?.description).toBe("");
    });
  });

  describe("An entry built from its declarations", () => {
    const files: Files = {
      ...REACT,
      "node_modules/pkg/package.json": '{ "name": "pkg", "types": "index.d.ts" }',
      "node_modules/pkg/index.d.ts": "export interface PkgProps { pkg: string }\n",
      "parent.ts": [
        "import type { HTMLAttributes } from 'react'",
        "export interface Parent extends HTMLAttributes<HTMLElement> { parent: string }",
      ].join("\n"),
      "types.ts": [
        "import type { PkgProps } from 'pkg'",
        "import type { Parent } from './parent'",
        "/**",
        " * Color docs.",
        " *",
        " * @deprecated Use tokens.",
        " */",
        "export enum Color {",
        "  /** Red docs. */",
        "  Red,",
        "  Green = 5,",
        "  Blue,",
        "  Name = 'name',",
        "  Shift = 1 << 2,",
        "  Computed = 'a'.length,",
        "}",
        "/** Generic docs. */",
        "export interface Generic<T extends string = 'a', U = T[]> extends PkgProps, Parent { value: T; items: U }",
        "export interface Broken extends MissingParent { own: string }",
        "export type Alias<T extends string> = { value: T }",
        "export type Scalar = 'a' | 'b'",
        "export type Callback = (value: string) => void",
      ].join("\n"),
    };

    it.each([
      ["Color", "enum", ["Red", "Green", "Blue", "Name", "Shift", "Computed"], []],
      ["Generic", "interface", ["parent", "value", "items"], ["PkgProps", "HTMLAttributes"]],
      ["Broken", "interface", ["own"], ["MissingParent"]],
      ["Alias", "typeAlias", ["value"], []],
      ["Scalar", "typeAlias", [], []],
      ["Callback", "typeAlias", [], []],
    ] as const)("Documents %s", (typeName, kind, names, parents) => {
      const root = writeProject(files);
      const entry = createProject().getSchema({
        sourceFile: join(root, "types.ts"),
        typeName,
      })?.entries[0];
      expect(entry).toMatchObject({
        name: typeName,
        kind,
      });
      expect(namesOf(entry)).toEqual(names);
      expect((entry?.heritage ?? []).map(({ name }) => name)).toEqual(parents);
    });

    it("Reads the description, tags, source, and type parameters from the declaration", () => {
      const root = writeProject(files);
      const sourceFile = join(root, "types.ts");
      const project = createProject();
      expect(
        project.getSchema({
          sourceFile,
          typeName: "Color",
        })?.entries[0],
      ).toMatchObject({
        description: "Color docs.",
        tags: { deprecated: "Use tokens." },
        source: {
          filePath: normalize(sourceFile),
          line: 8,
        },
      });
      expect(
        project.getSchema({
          sourceFile,
          typeName: "Generic",
        })?.entries[0],
      ).toMatchObject({
        description: "Generic docs.",
        typeParameters: [
          {
            name: "T",
            constraint: { name: "string" },
            default: { value: "'a'" },
          },
          {
            name: "U",
            default: { kind: "array" },
          },
        ],
      });
    });

    it("Evaluates enum members with the checker", () => {
      const root = writeProject(files);
      const entry = createProject().getSchema({
        sourceFile: join(root, "types.ts"),
        typeName: "Color",
      })?.entries[0];
      expect(entry?.properties.map(({ name, type }) => [name, type])).toEqual([
        [
          "Red",
          {
            kind: "literal",
            value: "0",
          },
        ],
        [
          "Green",
          {
            kind: "literal",
            value: "5",
          },
        ],
        [
          "Blue",
          {
            kind: "literal",
            value: "6",
          },
        ],
        [
          "Name",
          {
            kind: "literal",
            value: "'name'",
          },
        ],
        [
          "Shift",
          {
            kind: "literal",
            value: "4",
          },
        ],
        [
          "Computed",
          {
            kind: "unresolved",
            text: "'a'.length",
          },
        ],
      ]);
      expect(propertyOf(entry, "Red")).toMatchObject({
        description: "Red docs.",
        readonly: true,
      });
    });
  });

  describe("References and related types", () => {
    const schemaOf = (options: SchemaOfOptions) => {
      const { files, typeName = "Target", config = {} } = options;

      const root = writeProject(files);
      const result = createProject({ ...config }).getSchemaBuildResult({
        sourceFile: join(root, "target.ts"),
        typeName,
      });

      return {
        root,
        entry: result?.schema?.entries[0],
        related: result?.schema?.related ?? [],
        diagnostics: result?.diagnostics.map(({ code }) => code),
      };
    };
    const relatedNames = (related: DocEntry[]) => {
      return related.map(({ name }) => name).sort();
    };

    it("Links a type the referencing file never imports", () => {
      const { root, entry, related } = schemaOf({
        files: {
          "tooltip.ts":
            "export type TooltipRole = 'tooltip' | 'dialog'\nexport interface TooltipRootProps { role?: TooltipRole }\n",
          "target.ts":
            "import type { TooltipRootProps } from './tooltip'\nexport interface Target { contentRole?: TooltipRootProps['role'] }\n",
        },
      });
      const filePath = normalize(join(root, "tooltip.ts"));
      expect(propertyOf(entry, "contentRole")?.type).toEqual({
        kind: "reference",
        name: "TooltipRole",
        target: {
          name: "TooltipRole",
          filePath,
        },
      });
      expect(related.map(({ name, source }) => [name, source.filePath])).toEqual([
        ["TooltipRole", filePath],
      ]);
    });

    it("Links a type the checker computed instead of an authored node", () => {
      const { entry, related } = schemaOf({
        files: {
          "mode.ts":
            "export type Mode = 'a' | 'b'\nexport const config: { mode: Mode } = { mode: 'a' }\n",
          "target.ts":
            "import { config } from './mode'\nexport interface Target { mode: (typeof config)['mode'] }\n",
        },
      });
      expect(propertyOf(entry, "mode")?.type).toMatchObject({
        kind: "reference",
        name: "Mode",
        target: { name: "Mode" },
      });
      expect(relatedNames(related)).toEqual(["Mode"]);
    });

    it("Tells apart types that share a name and keeps the authored one", () => {
      const { root, entry, related } = schemaOf({
        files: {
          "a.ts": "export interface Item { a: string }\n",
          "b.ts": "export interface Item { b: string }\n",
          "target.ts": [
            "import type { Item } from './a'",
            "import type { Item as Other } from './b'",
            "export interface Target { first: Item; second: Other }",
          ].join("\n"),
        },
      });
      expect(propertyOf(entry, "first")?.type).toMatchObject({
        name: "Item",
        target: {
          name: "Item",
          filePath: normalize(join(root, "a.ts")),
        },
      });
      expect(propertyOf(entry, "second")?.type).toMatchObject({
        name: "Other",
        target: {
          name: "Item",
          filePath: normalize(join(root, "b.ts")),
        },
      });
      expect(related.map((item) => namesOf(item)?.[0]).sort()).toEqual(["a", "b"]);
    });

    it("Keeps the target of each same-named type when union members merge a property", () => {
      const member = (kind: string, item: string) => {
        return `${item}\nexport interface ${kind.toUpperCase()} { kind: '${kind}'; item: Item }\n`;
      };
      const itemTargets = (files: Files) => {
        const { root, entry, related } = schemaOf({
          files: {
            ...files,
            "target.ts":
              "import type { A } from './a'\nimport type { B } from './b'\nexport type Target = A | B\n",
          },
        });
        const type = propertyOf(entry, "item")?.type;
        const members = type?.kind === "union" ? type.members : [type];
        const relative = (filePath = "") => filePath.slice(normalize(root).length + 1);

        return {
          targets: members.map(
            (item) => item?.kind === "reference" && relative(item.target?.filePath),
          ),
          related: related
            .filter(({ name }) => name === "Item")
            .map(({ source }) => relative(source.filePath))
            .sort(),
        };
      };

      expect(
        itemTargets({
          "a.ts": member("a", "export interface Item { a: number }"),
          "b.ts": member("b", "export interface Item { b: string }"),
        }),
      ).toEqual({
        targets: ["a.ts", "b.ts"],
        related: ["a.ts", "b.ts"],
      });
      expect(
        itemTargets({
          "item.ts": "export interface Item { shared: number }\n",
          "a.ts": member("a", "import type { Item } from './item'"),
          "b.ts": member("b", "import type { Item } from './item'"),
        }),
      ).toEqual({
        targets: ["item.ts"],
        related: ["item.ts"],
      });
    });

    it("Follows related types transitively and stops at cycles", () => {
      const { entry, related } = schemaOf({
        files: {
          "target.ts": [
            "interface Leaf { leaf: string }",
            "interface Tree { next?: Tree; leaf: Leaf; root: Target }",
            "export interface Target { self?: Target; tree: Tree }",
          ].join("\n"),
        },
      });
      expect(propertyOf(entry, "self")?.type).toMatchObject({ target: { name: "Target" } });
      expect(relatedNames(related)).toEqual(["Leaf", "Tree"]);
    });

    it("Documents a generic once and links its arguments", () => {
      const { entry, related } = schemaOf({
        files: {
          "target.ts": [
            "interface Shape { side: number }",
            "interface Box<T> { value: T }",
            "export interface Target { first: Box<Shape>; second: Box<string> }",
          ].join("\n"),
        },
      });
      expect(propertyOf(entry, "first")?.type).toMatchObject({
        name: "Box",
        target: { name: "Box" },
        typeArguments: [
          {
            name: "Shape",
            target: { name: "Shape" },
          },
        ],
      });
      expect(relatedNames(related)).toEqual(["Box", "Shape"]);
      expect(related.find(({ name }) => name === "Box")?.typeParameters).toMatchObject([
        { name: "T" },
      ]);
    });

    it("Names a default export and a namespace member by their declaration", () => {
      const { entry, related } = schemaOf({
        files: {
          "declared.ts": "export default interface Declared { declared: string }\n",
          "target.ts": [
            "import type Local from './declared'",
            "export namespace Space { export interface Inner { inner: string } }",
            "export enum Color { Red = 'red' }",
            "export interface Target { first: Local; second: Space.Inner; third: Color }",
          ].join("\n"),
        },
      });
      expect(propertyOf(entry, "first")?.type).toMatchObject({
        name: "Local",
        target: { name: "Declared" },
      });
      expect(propertyOf(entry, "second")?.type).toMatchObject({
        name: "Space.Inner",
        target: { name: "Inner" },
      });
      expect(relatedNames(related)).toEqual(["Color", "Declared", "Inner"]);
      expect(namesOf(related.find(({ name }) => name === "Inner"))).toEqual(["inner"]);
    });

    it("Gives no target to what cannot expand and applies display names once", () => {
      const { entry, related } = schemaOf({
        files: {
          ...REACT,
          "shared.ts": "export interface Shared { secret: string }",
          "target.ts": [
            "import type * as React from 'react'",
            "import type { CSSProperties } from 'react'",
            "import type { Shared as Masked } from './shared'",
            "interface Hidden { secret: string }",
            "export interface Target<T> {",
            "  parameter: T",
            "  library: HTMLElement",
            "  external: CSSProperties",
            "  ignored: Hidden",
            "  renamed: Masked",
            "  aliased: React.ReactNode",
            "}",
          ].join("\n"),
        },
        typeName: "Target",
        config: { ignoreTypes: ["Hidden", "Shared"] },
      });

      for (const [name, reference] of [
        ["parameter", "T"],
        ["library", "HTMLElement"],
        ["external", "CSSProperties"],
        ["ignored", "Hidden"],
        ["renamed", "Masked"],
        ["aliased", "ReactNode"],
      ]) {
        expect(propertyOf(entry, name)?.type).toEqual({
          kind: "reference",
          name: reference,
        });
      }

      expect(related).toEqual([]);
    });

    it.each(["Shared", "Masked"])("Ignores a renamed import by the name %s", (ignored) => {
      const files = {
        "shared.ts": "export interface Shared { secret: string }",
        "target.ts": [
          "import type { Shared as Masked } from './shared'",
          "export interface ByHeritage extends Masked { own: string }",
          "export type ByIntersection = Masked & { own: string }",
        ].join("\n"),
      };
      const byHeritage = schemaOf({
        files,
        typeName: "ByHeritage",
        config: { ignoreTypes: [ignored] },
      }).entry;
      const byIntersection = schemaOf({
        files,
        typeName: "ByIntersection",
        config: { ignoreTypes: [ignored] },
      }).entry;

      expect(byHeritage?.properties.map((property) => property.name)).toEqual(["own"]);
      expect(byHeritage?.heritage).toEqual([
        expect.objectContaining({
          name: "Masked",
          reason: "ignored",
        }),
      ]);
      expect(byIntersection?.properties.map((property) => property.name)).toEqual(["own"]);
    });

    it("Expands a package type only when external types resolve", () => {
      const files = {
        ...FLOATING,
        "target.ts":
          "import type { FloatingFocusManagerProps } from 'floating'\nexport interface Target { manager: FloatingFocusManagerProps; library: HTMLElement }\n",
      };
      expect(
        schemaOf({
          files,
        }).related,
      ).toEqual([]);
      const resolved = schemaOf({
        files,
        typeName: "Target",
        config: {
          externalTypes: "resolve",
          presets: [],
        },
      });
      expect(propertyOf(resolved.entry, "manager")?.type).toMatchObject({
        target: { name: "FloatingFocusManagerProps" },
      });
      expect(propertyOf(resolved.entry, "library")?.type).toEqual({
        kind: "reference",
        name: "HTMLElement",
      });
      expect(relatedNames(resolved.related)).toEqual(["FloatingFocusManagerProps"]);
    });

    it("Leaves out related types only a filtered property refers to", () => {
      const { entry, related } = schemaOf({
        files: {
          "target.ts": [
            "interface Secret { secret: string }",
            "interface Shown { shown: string }",
            "export interface Target { hidden: Secret; visible: Shown }",
          ].join("\n"),
        },
        typeName: "Target",
        config: { skipPropsWithName: ["hidden"] },
      });
      expect(namesOf(entry)).toEqual(["visible"]);
      expect(relatedNames(related)).toEqual(["Shown"]);
    });

    it("Reports an unresolved member of a related type", () => {
      const { related, diagnostics } = schemaOf({
        files: {
          "target.ts": [
            "import type { Base } from './missing'",
            "type Shown = Base & { shown: string }",
            "export interface Target { visible: Shown }",
          ].join("\n"),
        },
      });
      expect(namesOf(related.find(({ name }) => name === "Shown"))).toEqual(["shown"]);
      expect(diagnostics).toEqual(["module-resolution-failed"]);
    });

    it("Rebuilds when a barrel a related type goes through changes", () => {
      const root = writeProject({
        "first.ts": "export interface Leaf { first: string }\n",
        "second.ts": "export interface Leaf { second: string }\n",
        "barrel.ts": "export type { Leaf } from './first'\n",
        "middle.ts":
          "import type { Leaf } from './barrel'\nexport interface Middle { leaf: Leaf }\n",
        "target.ts":
          "import type { Middle } from './middle'\nexport interface Target { middle: Middle }\n",
      });
      const project = createProject();
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      const leaf = () => {
        return project.getSchema(request)?.related?.find(({ name }) => name === "Leaf");
      };
      expect(namesOf(leaf())).toEqual(["first"]);

      writeFileSync(join(root, "barrel.ts"), "export type { Leaf } from './second'\n");
      project.refreshFile(join(root, "barrel.ts"));
      expect(namesOf(leaf())).toEqual(["second"]);
    });

    it("Uses the given path for types of an in-memory source", () => {
      const schema = generateDocsFromSource({
        source: "export type Mode = 'a' | 'b'\nexport interface Target { mode: Mode }\n",
        typeName: "Target",
        fileName: "memory.ts",
      });
      expect(schema.entries[0].properties[0].type).toEqual({
        kind: "reference",
        name: "Mode",
        target: {
          name: "Mode",
          filePath: "memory.ts",
        },
      });
      expect(schema.related?.map(({ source }) => source.filePath)).toEqual(["memory.ts"]);
    });

    it("Builds the same schema whatever was built before", () => {
      const files = {
        "shared.ts": "export interface Leaf { leaf: string }\nexport type Mode = 'a' | 'b'\n",
        "other.ts":
          "import type { Leaf, Mode } from './shared'\nexport interface Other { mode: Mode; leaf: Leaf }\n",
        "target.ts":
          "import type { Leaf, Mode } from './shared'\nexport interface Target { leaf: Leaf; mode: Mode }\n",
      };
      const root = writeProject(files);
      const request = {
        sourceFile: join(root, "target.ts"),
        typeName: "Target",
      };
      const fresh = createProject().getSchema(request);
      const project = createProject();
      project.getSchema({
        sourceFile: join(root, "other.ts"),
        typeName: "Other",
      });
      expect(project.getSchema(request)).toEqual(fresh);
    });
  });

  describe("Unresolved members", () => {
    const LABEL = "{\n  /** Label. */\n  label: string\n}";
    const resultOf = (files: Files, typeName = "ButtonProps") => {
      const root = writeProject(files);
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "button.ts"),
        typeName,
      });

      return {
        entry: result?.schema?.entries[0],
        diagnostics: result?.diagnostics.map(({ code, specifier }) => {
          return {
            code,
            specifier,
          };
        }),
      };
    };

    it.each([
      [
        "a missing file",
        `import type { Base } from './missing'\nexport type ButtonProps = Base & ${LABEL}`,
        {
          code: "module-resolution-failed",
          specifier: "./missing",
        },
      ],
      [
        "a package that is not installed",
        `import type { Base } from 'missing'\nexport type ButtonProps = Base & ${LABEL}`,
        {
          code: "module-resolution-failed",
          specifier: "missing",
        },
      ],
      [
        "a name the module does not export",
        `import type { Bse } from './base'\nexport type ButtonProps = Bse & ${LABEL}`,
        {
          code: "type-resolution-failed",
          specifier: undefined,
        },
      ],
      [
        "a name that does not exist",
        `export type ButtonProps = Nowhere & ${LABEL}`,
        {
          code: "type-resolution-failed",
          specifier: undefined,
        },
      ],
      [
        "a missing parent",
        `import type { Base } from './missing'\nexport interface ButtonProps extends Base ${LABEL}`,
        {
          code: "module-resolution-failed",
          specifier: "./missing",
        },
      ],
    ])("Keeps the table and reports %s", (_, source, diagnostic) => {
      const { entry, diagnostics } = resultOf({
        "base.ts": "export interface Base { base: string }\n",
        "button.ts": source,
      });
      expect(namesOf(entry)).toEqual(["label"]);
      expect(propertyOf(entry, "label")?.description).toBe("Label.");
      expect(diagnostics).toEqual([diagnostic]);
    });

    it("Keeps the members that resolve and the aliases that hold the unresolved one", () => {
      const { entry, diagnostics } = resultOf({
        "base.ts": "export interface Base { base: string }\n",
        "button.ts": [
          "import type { Base } from './base'",
          "import type { Lost } from './missing'",
          "type Shared = Base & Lost & { shared: string }",
          "type Single = Shared & { multiple?: false }",
          "type Multiple = Shared & { multiple: true; extra: string }",
          "export type ButtonProps = Single | Multiple",
        ].join("\n"),
      });
      expect(namesOf(entry)).toEqual(["base", "shared", "multiple", "extra"]);
      expect(propertyOf(entry, "base")?.optional).toBe(false);
      expect(propertyOf(entry, "extra")?.optional).toBe(true);
      expect(entry?.type.kind).toBe("union");
      expect(diagnostics).toEqual([
        {
          code: "module-resolution-failed",
          specifier: "./missing",
        },
      ]);
    });

    it("Shows an alias of an unresolved type by its authored name", () => {
      const { entry, diagnostics } = resultOf({
        "button.ts": "import type { Base } from './missing'\nexport type ButtonProps = Base\n",
      });
      expect(entry?.properties).toEqual([]);
      expect(entry?.type).toMatchObject({
        kind: "reference",
        name: "Base",
      });
      expect(diagnostics).toEqual([
        {
          code: "module-resolution-failed",
          specifier: "./missing",
        },
      ]);
    });

    it("Leaves an alias written as any alone", () => {
      const { entry, diagnostics } = resultOf({
        "button.ts":
          "export type Loose = any\nexport type ButtonProps = Loose & { label: string }\n",
      });
      expect(entry?.properties).toEqual([]);
      expect(entry?.type).toMatchObject({
        kind: "intrinsic",
        name: "any",
      });
      expect(diagnostics).toEqual([]);
    });

    it("Survives an alias that refers to itself through an unresolved member", () => {
      const { entry } = resultOf({
        "button.ts": "export type ButtonProps = Nowhere & { label: string } & ButtonProps\n",
      });
      expect(namesOf(entry)).toEqual(["label"]);
    });
  });

  describe("Types the checker converts", () => {
    const entry = (source: string) => {
      return entryOf({
        files: { "types.ts": source },
        sourceFile: "types.ts",
        typeName: "Target",
      });
    };

    it("Substitutes the type arguments of a generic parent", () => {
      const target = entry(
        "interface Box<T> { value: T; list: T[] }\nexport interface Target extends Box<'a'> {}",
      );
      expect(propertyOf(target, "value")?.type).toEqual({
        kind: "literal",
        value: "'a'",
      });
      expect(propertyOf(target, "list")?.type).toEqual({
        kind: "array",
        elementType: {
          kind: "literal",
          value: "'a'",
        },
      });
    });

    it("Keeps a type parameter of the documented type", () => {
      const target = entryOf({
        files: { "types.ts": "export interface Target<T> { value: T }" },
        sourceFile: "types.ts",
        typeName: "Target",
      });
      expect(propertyOf(target, "value")?.type).toMatchObject({
        kind: "reference",
        name: "T",
      });
    });

    /*
     * `Readonly` and `-readonly` set the flag through internal checker flags, not a modifier; see the
     * TS 7.1 note on `isReadonlyProperty`.
     */
    it.each([
      [
        "a plain property",
        "export interface Target { readonly x: string; y: string }",
        [true, false],
      ],
      [
        "Readonly<A>",
        "interface A { x: string; y: string }\nexport type Target = Readonly<A>",
        [true, true],
      ],
      [
        "-readonly over a readonly source",
        "interface A { readonly x: string; readonly y: string }\nexport type Target = { -readonly [K in keyof A]: A[K] }",
        [false, false],
      ],
      [
        "a local Readonly that keeps modifiers",
        "type Readonly<T> = { [K in keyof T]: T[K] }\ninterface A { readonly x: string; y: string }\nexport type Target = Readonly<A>",
        [true, false],
      ],
      [
        "a generic parent",
        "interface Box<T> { readonly x: T; y: T }\nexport interface Target extends Box<string> {}",
        [true, false],
      ],
    ])("Reports the resulting readonly of %s", (_name, source, expected) => {
      const target = entry(source);
      expect(["x", "y"].map((name) => propertyOf(target, name)?.readonly)).toEqual(expected);
    });

    it.each([
      ["as authored", "export interface Target { f(a: string): string; f(a: number): number }"],
      [
        "by the checker",
        "interface Box<T> { f(a: T): T; f(a: number): number }\nexport interface Target extends Box<string> {}",
      ],
    ])("Shows the overloads of a method %s as an intersection", (_name, source) => {
      const signature = (name: string) => {
        const type = {
          kind: "primitive",
          name,
        };

        return {
          kind: "function",
          parameters: [{ name: "a", type }],
          returnType: type,
        };
      };
      const target = entry(source);

      expect(namesOf(target)).toEqual(["f"]);
      expect(propertyOf(target, "f")?.type).toMatchObject({
        kind: "intersection",
        members: [signature("string"), signature("number")],
      });
    });

    it("Gives mapped properties without declarations their real type", () => {
      const target = entry("export type Target = Record<'b' | 'a', string>");
      expect(target?.properties.map(({ name, type }) => [name, type])).toEqual([
        [
          "a",
          {
            kind: "primitive",
            name: "string",
          },
        ],
        [
          "b",
          {
            kind: "primitive",
            name: "string",
          },
        ],
      ]);
    });

    it("Expands an inferred object literal instead of naming it", () => {
      const target = entry(
        "const config = { inner: { size: 1 } }\nexport interface Target { made: (typeof config)['inner'] }",
      );
      expect(propertyOf(target, "made")?.type).toMatchObject({
        kind: "object",
        properties: [{ name: "size" }],
      });
    });

    it("Keeps the name of a union or intersection the project named", () => {
      const target = entry(
        [
          "type Mode = 'a' | 'b'",
          "type Named = { a: string } & { b: string }",
          "declare const make: () => { mode: Mode; named: Named }",
          "export type Target = ReturnType<typeof make>",
        ].join("\n"),
      );
      expect(propertyOf(target, "mode")?.type).toMatchObject({
        kind: "reference",
        name: "Mode",
      });
      expect(propertyOf(target, "named")?.type).toMatchObject({
        kind: "reference",
        name: "Named",
      });
    });

    it("Takes the JSDoc of the intersection member that overrides a property", () => {
      const target = entry(
        [
          "type Base = {",
          "  /**",
          "   * Base docs.",
          "   *",
          "   * @default 1",
          "   */",
          "  size: number",
          "}",
          "export type Target = Base & {",
          "  /** Own docs. */",
          "  size: number",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "size")).toMatchObject({
        description: "Own docs.",
        defaultValue: "1",
        tags: { default: "1" },
      });
    });

    it("Shows the resulting type of a property intersection members redeclare", () => {
      const target = entry(
        [
          "type Mode = 'a' | 'b'",
          "type Base = {",
          "  narrowed: string | number",
          "  widened: 'a'",
          "  picked?: string | null",
          "  named: string",
          "  both: { a: string }",
          "}",
          "export type Target = Base & Pick<Base, 'picked'> & {",
          "  narrowed: string",
          "  widened: string",
          "  picked?: string",
          "  named: Mode",
          "  both: { b: string }",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "narrowed")?.type).toEqual({
        kind: "primitive",
        name: "string",
      });
      expect(propertyOf(target, "widened")?.type).toEqual({
        kind: "literal",
        value: "'a'",
      });
      expect(propertyOf(target, "picked")?.type).toEqual({
        kind: "primitive",
        name: "string",
      });
      expect(propertyOf(target, "named")?.type).toMatchObject({
        kind: "reference",
        name: "Mode",
      });
      expect(propertyOf(target, "both")?.type).toMatchObject({ kind: "intersection" });
    });

    it.each<[string, string, string[], object?]>([
      [
        "Required",
        "type A = { x?: string | null | undefined }\nexport type Target = Required<A>",
        ["string", "null"],
      ],
      [
        "a parent made of Required and Pick",
        "type Size = 's' | 'm'\ntype A = { x?: Size | undefined }\nexport interface Target extends Required<Pick<A, 'x'>> {}",
        ["Size"],
      ],
      [
        "a written -?",
        "type A = { x?: string | undefined }\nexport type Target = { [K in keyof A]-?: A[K] }",
        ["string"],
      ],
      [
        "a plain required property",
        "export type Target = { x: string | undefined }",
        ["string", "undefined"],
      ],
      [
        "Required over a required property",
        "type A = { x: string | undefined }\nexport type Target = Required<A>",
        ["string", "undefined"],
      ],
      [
        "Required with exactOptionalPropertyTypes",
        "type A = { x?: string | undefined }\nexport type Target = Required<A>",
        ["string", "undefined"],
        { exactOptionalPropertyTypes: true },
      ],
    ])(
      "Shows undefined only where the checker keeps it: %s",
      (_name, source, expected, options = {}) => {
        const target = entryOf({
          files: {
            "tsconfig.json": JSON.stringify({
              compilerOptions: {
                strict: true,
                ...options,
              },
            }),
            "types.ts": source,
          },
          sourceFile: "types.ts",
          typeName: "Target",
        });
        const property = propertyOf(target, "x");
        const type = property?.type;

        expect(property?.optional).toBe(false);
        expect(type?.kind === "union" ? type.members : [type]).toMatchObject(
          expected.map((name) => ({ name })),
        );
      },
    );

    it("Prefers the default of the intersection member that overrides a property", () => {
      const target = entry(
        [
          "type Base = {",
          "  /** @default 1 */",
          "  size: number",
          "}",
          "export type Target = Base & {",
          "  /**",
          "   * Own docs.",
          "   *",
          "   * @default 2",
          "   */",
          "  size: number",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "size")?.defaultValue).toBe("2");
    });

    it("Prefers the override over a picked property that has no value declaration", () => {
      const target = entry(
        [
          "interface Root {",
          "  /** @default right */",
          "  placement?: 'right' | 'top'",
          "}",
          "export type Target = Pick<Root, 'placement'> & {",
          "  /** @default top */",
          "  placement?: 'right' | 'top'",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "placement")?.defaultValue).toBe("top");
    });

    it("Keeps the default of a parent when the interface overrides a property", () => {
      const target = entry(
        [
          "interface Base {",
          "  /**",
          "   * Base docs.",
          "   *",
          "   * @default 1",
          "   */",
          "  size?: number",
          "}",
          "export interface Target extends Base {",
          "  /** Own docs. */",
          "  size?: 1 | 2",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "size")).toMatchObject({
        description: "Own docs.",
        defaultValue: "1",
      });
    });

    it("Keeps the type query as authored and links the types around it", () => {
      const target = entry(
        [
          "declare const Option: () => void",
          "declare function useManager(): { focus: () => void }",
          "interface Box<T, C> { value: T; type: C }",
          "interface Shape { side: number }",
          "export interface Target {",
          "  plain: typeof Option",
          "  element: Box<Shape, typeof Option>",
          "  result: ReturnType<typeof useManager>",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "plain")?.type).toEqual({
        kind: "typeof",
        name: "Option",
      });
      expect(propertyOf(target, "element")?.type).toEqual({
        kind: "reference",
        name: "Box",
        typeArguments: [
          expect.objectContaining({
            kind: "reference",
            name: "Shape",
          }),
          {
            kind: "typeof",
            name: "Option",
          },
        ],
        target: expect.anything(),
      });
      expect(propertyOf(target, "result")?.type).toMatchObject({
        kind: "reference",
        name: "ReturnType",
        typeArguments: [
          {
            kind: "typeof",
            name: "useManager",
          },
        ],
      });
    });

    it("Computes an indexed access of a type query", () => {
      const target = entry(
        [
          "const SIZES = { sm: 'small', md: 'medium' } as const",
          "export interface Target {",
          "  one: (typeof SIZES)['sm']",
          "  all: (typeof SIZES)[keyof typeof SIZES]",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "one")?.type).toMatchObject({
        kind: "literal",
        value: "'small'",
      });
      expect(propertyOf(target, "all")?.type).toMatchObject(literals("'medium'", "'small'"));
    });

    it("Keeps null, a named rest element, and the authored order of a literal union", () => {
      const target = entry(
        [
          "export interface Target {",
          "  size: 'small' | 'large'",
          "  value: string | null",
          "  items: [first: string, ...rest: number[]]",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "size")?.type).toEqual(literals("'small'", "'large'"));
      expect(propertyOf(target, "value")?.type).toEqual({
        kind: "union",
        members: [
          {
            kind: "primitive",
            name: "string",
          },
          {
            kind: "intrinsic",
            name: "null",
          },
        ],
      });
      expect(propertyOf(target, "items")?.type).toEqual({
        kind: "tuple",
        elements: [
          {
            kind: "primitive",
            name: "string",
          },
          {
            kind: "rest",
            type: {
              kind: "array",
              elementType: {
                kind: "primitive",
                name: "number",
              },
            },
          },
        ],
      });
    });

    it("Reports parents and composed members as inherited, own literal members as not", () => {
      const seen = new Map<string, boolean>();
      entryOf({
        files: {
          "types.ts": [
            "type Composed = { composed: string }",
            "type Native<T extends 'a'> = T extends 'a' ? { native: string } : {}",
            "export type Target = Composed & Native<'a'> & { own: string }",
          ].join("\n"),
        },
        sourceFile: "types.ts",
        typeName: "Target",
        config: {
          propFilter: (prop, context) => {
            seen.set(prop.name, context.inherited);

            return true;
          },
        },
      });
      expect(seen).toEqual(
        new Map([
          ["composed", true],
          ["native", true],
          ["own", false],
        ]),
      );
    });

    it("Keeps the authored names around a part only the checker can compute", () => {
      const target = entry(
        [
          "const SIZES = { sm: 1, md: 2 } as const",
          "type Id = string",
          "export interface Target {",
          "  pair: [Id, keyof typeof SIZES]",
          "  scalars: [1n, object, never]",
          "  accessor: { get value(): Id } | Id",
          "}",
        ].join("\n"),
      );
      expect(propertyOf(target, "pair")?.type).toEqual({
        kind: "tuple",
        elements: [
          expect.objectContaining({
            kind: "reference",
            name: "Id",
          }),
          literals("'md'", "'sm'"),
        ],
      });
      expect(propertyOf(target, "scalars")?.type).toMatchObject({
        kind: "tuple",
        elements: [
          {
            kind: "literal",
            value: "1n",
          },
          { name: "object" },
          {
            kind: "intrinsic",
            name: "never",
          },
        ],
      });
      expect(propertyOf(target, "accessor")?.type).toMatchObject({
        kind: "union",
        members: [
          {
            kind: "object",
            properties: [{ name: "value" }],
          },
          {
            kind: "reference",
            name: "Id",
          },
        ],
      });
    });

    it("Keeps an inferred type parameter as written", () => {
      const target = entry(
        ["export interface Target<T> {", "  awaited: T extends Promise<infer U> ? U : T", "}"].join(
          "\n",
        ),
      );
      expect(propertyOf(target, "awaited")?.type).toMatchObject({
        kind: "conditional",
        extendsType: {
          kind: "reference",
          name: "Promise",
          typeArguments: [
            {
              kind: "infer",
              name: "U",
            },
          ],
        },
        trueType: {
          kind: "reference",
          name: "U",
        },
      });
    });

    it("Substitutes a type parameter nested anywhere in a parent's property", () => {
      const target = entry(
        [
          "type Id = string",
          "interface Box<T> {",
          "  nested: { value: T }",
          "  callback: (value: T, extra?: Id) => void",
          "  method(value: T): void",
          "  indexed: Box<T>['nested']",
          "}",
          "export interface Target extends Box<'a'> {}",
        ].join("\n"),
      );
      const a = {
        kind: "literal",
        value: "'a'",
      };
      expect(propertyOf(target, "nested")?.type).toMatchObject({
        kind: "object",
        properties: [
          {
            name: "value",
            type: a,
          },
        ],
      });
      expect(propertyOf(target, "callback")?.type).toMatchObject({
        kind: "function",
        parameters: [
          {
            name: "value",
            type: a,
            optional: false,
          },
          {
            name: "extra",
            optional: true,
          },
        ],
      });
      expect(propertyOf(target, "method")?.type).toMatchObject({
        kind: "function",
        parameters: [
          {
            name: "value",
            type: a,
          },
        ],
      });
      expect(propertyOf(target, "indexed")?.type).toMatchObject({
        kind: "object",
        properties: [
          {
            name: "value",
            type: a,
          },
        ],
      });
    });

    it("Computes the property of a concrete type, even a scalar one", () => {
      const target = entry(
        "interface Field { label: string; self: Field['label'] }\nexport interface Target { label: Field['label']; self: Field['self'] }",
      );
      expect(propertyOf(target, "label")?.type).toEqual({
        kind: "primitive",
        name: "string",
      });
      expect(propertyOf(target, "self")?.type).toEqual({
        kind: "primitive",
        name: "string",
      });
    });

    it("Puts project members of a computed union before package ones", () => {
      const target = entry(
        [
          "interface Box<T> { value: T }",
          "interface Local { a: string }",
          "export interface Target extends Box<Date | Local> {}",
        ].join("\n"),
      );
      expect(propertyOf(target, "value")?.type).toMatchObject({
        kind: "union",
        members: [
          {
            kind: "reference",
            name: "Local",
          },
          {
            kind: "reference",
            name: "Date",
          },
        ],
      });
    });

    it("Reads a tag named like an Object member as an ordinary tag", () => {
      const target = entryOf({
        files: {
          "types.ts": [
            "export interface Target {",
            "  /**",
            "   * @constructor",
            "   * @toString first",
            "   * @toString second",
            "   */",
            "  value: string",
            "}",
          ].join("\n"),
        },
        sourceFile: "types.ts",
        typeName: "Target",
        config: { tags: {} },
      });
      expect(propertyOf(target, "value")?.tags).toEqual({
        constructor: true,
        tostring: ["first", "second"],
      });
    });
  });
});

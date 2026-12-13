import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { generateDocs } from "../../src/index";
import { createProject, normalize, writeFiles, writeProject } from "../support/project.test-utils";

type PropertyNamesOptions = {
  root: string;
  typeName?: string;
  config?: {};
};

const fixturesDir = resolve(__dirname, "..", "fixtures", "cross-file");
const representativeFixturesDir = resolve(__dirname, "..", "fixtures", "representative");

const propertyNames = (options: PropertyNamesOptions): string[] => {
  const { root, typeName = "ButtonProps", config = {} } = options;

  return generateDocs({
    filePath: join(root, "src", "button.ts"),
    typeName,
    config,
  }).entries[0].properties.map((property) => property.name);
};

const EXTERNAL_LIB = {
  "node_modules/external-lib/package.json": JSON.stringify({ types: "index.d.ts" }),
  "node_modules/external-lib/index.d.ts": "export interface ExternalProps { external: string }\n",
};

const linkPackage = (root: string, target: string): void => {
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(root, target),
    join(root, "node_modules/package-a"),
    process.platform === "win32" ? "junction" : "dir",
  );
};

const linkedProject = (preserveSymlinks = false) => {
  const store = "node_modules/.pnpm/package-a/node_modules";
  const root = writeProject({
    "tsconfig.json": JSON.stringify({ compilerOptions: { preserveSymlinks } }),
    "props.ts": [
      'import type { Rect } from "package-a";',
      "export type Boundary = Rect | string | undefined;",
      "export interface Props extends Rect { boundary?: Boundary }",
    ].join("\n"),
    [`${store}/package-a/index.d.ts`]:
      'import type { Rect } from "package-b"; export type { Rect };',
  });
  linkPackage(root, `${store}/package-a`);

  return {
    root,
    store,
  };
};

describe("[Resolver] generateDocs resolution", () => {
  describe("Linked packages", () => {
    it.each([
      [false, "reference", ["boundary"]],
      [false, "resolve", ["width", "height", "boundary"]],
      [true, "resolve", ["logical", "boundary"]],
    ] as const)(
      "Resolves re-exports with preserveSymlinks=%s and externalTypes=%s",
      (preserveSymlinks, externalTypes, names) => {
        const { root, store } = linkedProject(preserveSymlinks);
        writeFiles(root, {
          [`${store}/package-b/index.d.ts`]:
            "export interface Rect { width: number; height: number }",
          ...(preserveSymlinks && {
            "node_modules/package-b/index.d.ts": "export interface Rect { logical: string }",
          }),
        });
        const project = createProject({ externalTypes });
        const sourceFile = join(root, "props.ts");
        const props = project.getSchemaBuildResult({
          sourceFile,
          typeName: "Props",
        });
        const boundary = project.getSchemaBuildResult({
          sourceFile,
          typeName: "Boundary",
        });
        const properties = props?.schema?.entries[0].properties;

        expect(props?.diagnostics).toEqual([]);
        expect(properties?.map((property) => property.name)).toEqual(names);
        expect(properties?.at(-1)?.type).toMatchObject({
          kind: "reference",
          target: { name: "Boundary", filePath: normalize(sourceFile) },
        });
        expect(boundary?.diagnostics).toEqual([]);
      },
    );

    it("Reports a missing transitive package behind a link", () => {
      const { root } = linkedProject();
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "props.ts"),
        typeName: "Boundary",
      });

      expect(result?.diagnostics).toContainEqual(
        expect.objectContaining({ code: "module-resolution-failed", specifier: "package-b" }),
      );
    });

    it("Refreshes a workspace dependency by its physical path", () => {
      const root = writeProject({
        "packages/a/index.ts": "export interface Base { before: string }",
        "props.ts": 'import type { Base } from "package-a"; export interface Props extends Base {}',
      });
      linkPackage(root, "packages/a");
      const project = createProject();
      const request = {
        sourceFile: join(root, "props.ts"),
        typeName: "Props",
      };
      const original = project.getSchemaBuildResult(request);
      const physical = realpathSync(join(root, "packages/a/index.ts"));

      expect(original?.schema?.entries[0].properties).toMatchObject([
        { name: "before", source: { filePath: normalize(physical) } },
      ]);

      writeFileSync(physical, "export interface Base { after: number }");
      expect(project.refreshFile(physical).affectedKeys).toContain(original?.key);

      const updated = project.getSchemaBuildResult(request);

      expect(updated?.schema?.entries[0].properties).toMatchObject([{ name: "after" }]);
      expect(project.getSchemaBuildResult(request)?.schema).toEqual(updated?.schema);
    });
  });

  it("Resolves cross-file heritage with inherited props first and parent JSDoc", () => {
    const button = generateDocs({
      filePath: resolve(fixturesDir, "button.ts"),
      typeName: "ButtonProps",
    }).entries[0];
    const iconButton = generateDocs({
      filePath: resolve(fixturesDir, "icon-button.ts"),
      typeName: "IconButtonProps",
    }).entries[0];

    expect(button).toMatchObject({
      name: "ButtonProps",
      kind: "interface",
      description: "Button component props.",
    });
    expect(button.properties.map((property) => property.name)).toEqual([
      "id",
      "className",
      "size",
      "variant",
      "disabled",
    ]);
    expect(button.properties[0]).toMatchObject({
      description: "Unique identifier.",
      optional: true,
    });
    expect(button.properties[2].type).toEqual({
      kind: "reference",
      name: "ButtonSize",
      target: {
        name: "ButtonSize",
        filePath: normalize(resolve(fixturesDir, "types.ts")),
      },
    });
    expect(iconButton.properties.map((property) => property.name)).toEqual([
      "id",
      "className",
      "size",
      "variant",
      "disabled",
      "icon",
      "iconOnly",
    ]);
  });

  it("Keeps ignored heritage as a located reference", () => {
    const result = generateDocs({
      filePath: resolve(fixturesDir, "button.ts"),
      typeName: "ButtonProps",
      config: { ignoreTypes: ["BaseProps"] },
    });

    expect(result.entries[0].properties.map((property) => property.name)).toEqual([
      "size",
      "variant",
      "disabled",
    ]);
    expect(result.entries[0].heritage).toEqual([
      {
        name: "BaseProps",
        reason: "ignored",
        source: {
          filePath: normalize(resolve(fixturesDir, "button.ts")),
          line: 7,
          column: 37,
        },
        target: {
          name: "BaseProps",
          filePath: normalize(resolve(fixturesDir, "types.ts")),
        },
      },
    ]);
  });

  it("Reports and clears module resolution diagnostics when the imported file appears", () => {
    const root = writeProject({
      "src/public.ts":
        "import type { BaseProps } from './base'\nexport interface PublicProps extends BaseProps { label: string }\n",
    });
    const publicFile = join(root, "src", "public.ts");
    const project = createProject();
    const request = {
      sourceFile: publicFile,
      typeName: "PublicProps",
    };

    expect(project.getSchemaBuildResult(request)?.diagnostics).toEqual([
      expect.objectContaining({
        code: "module-resolution-failed",
        importer: normalize(publicFile),
        specifier: "./base",
      }),
    ]);

    const baseFile = join(root, "src", "base.ts");
    writeFileSync(baseFile, "export interface BaseProps { id: string }\n");
    project.refreshFile(baseFile);

    const recovered = project.getSchemaBuildResult(request);
    expect(recovered?.diagnostics).toEqual([]);
    expect(recovered?.schema?.entries[0].properties.map((property) => property.name)).toEqual([
      "id",
      "label",
    ]);
    expect(project.getDiagnostics()).toEqual([]);
  });

  it.each([
    ["an invalid setting", "broken first", { include: [123] }, ["broken", "valid"]],
    ["an invalid setting", "valid first", { include: [123] }, ["valid", "broken"]],
    ["a missing extends", "broken first", { extends: "./missing.json" }, ["broken", "valid"]],
    ["a missing extends", "valid first", { extends: "./missing.json" }, ["valid", "broken"]],
  ])("Keeps a tsconfig with %s out of another folder, %s", (_name, _order, tsconfig, order) => {
    const root = writeProject({
      "broken/tsconfig.json": JSON.stringify(tsconfig),
      "broken/types.ts": "export interface Props { broken: string }\n",
      "valid/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "valid/types.ts": "export interface Props { valid: string }\n",
    });
    const project = createProject();
    const diagnosticCodes = (folder: string) => {
      return project
        .getSchemaBuildResult({
          sourceFile: join(root, folder, "types.ts"),
          typeName: "Props",
        })
        ?.diagnostics.map((diagnostic) => diagnostic.code);
    };

    const codes = Object.fromEntries(order.map((folder) => [folder, diagnosticCodes(folder)]));

    expect(codes.valid).toEqual([]);
    expect(codes.broken).toContain("tsconfig-invalid");
  });

  it.each([
    ["Reports a broken configured tsconfig", "tsconfig.json", ["tsconfig-invalid"]],
    ["Ignores a broken sibling of the owner", "sibling/tsconfig.json", []],
  ])("%s with a schema a referenced project owns", (_name, broken, expected) => {
    const files: Record<string, object> = {
      "tsconfig.json": {
        files: [],
        references: [{ path: "./sibling" }, { path: "./owner" }],
      },
      "sibling/tsconfig.json": { include: ["*.ts"] },
      "owner/tsconfig.json": { include: ["*.ts"] },
    };
    const root = writeProject({
      ...Object.fromEntries(
        Object.entries(files).map(([file, tsconfig]) => [
          file,
          JSON.stringify(file === broken ? { ...tsconfig, extends: "./missing.json" } : tsconfig),
        ]),
      ),
      "sibling/other.ts": "export interface Other { other: string }\n",
      "owner/types.ts": "export interface Props { label: string }\n",
    });

    const result = createProject({
      tsconfig: join(root, "tsconfig.json"),
    }).getSchemaBuildResult({
      sourceFile: join(root, "owner/types.ts"),
      typeName: "Props",
    });

    expect(result?.schema).toBeDefined();
    expect(result?.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(expected);
  });

  it("Resolves related entries from inherited property source files", () => {
    const root = writeProject({
      "src/tokens.ts": "export type TokenName = 'primary' | 'secondary'\n",
      "src/base.ts": [
        "import type { TokenName } from './tokens'",
        "export interface BaseProps {",
        "  /** Token selected by inherited props. */",
        "  token?: TokenName",
        "}",
      ].join("\n"),
      "src/public.ts": [
        "import type { BaseProps } from './base'",
        "export interface PublicProps extends BaseProps {",
        "  label: string",
        "}",
      ].join("\n"),
    });

    const result = generateDocs({
      filePath: join(root, "src", "public.ts"),
      typeName: "PublicProps",
    });
    const token = result.entries[0].properties.find((property) => property.name === "token");

    expect(token?.type).toMatchObject({
      kind: "reference",
      name: "TokenName",
      target: {
        name: "TokenName",
        filePath: normalize(join(root, "src", "tokens.ts")),
      },
    });
    expect(result.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
  });

  it("Covers representative component props through barrels, aliases, callbacks, enums, tokens, and related links", () => {
    const result = generateDocs({
      filePath: resolve(representativeFixturesDir, "component.ts"),
      typeName: "LinkProps",
    });

    const entry = result.entries[0];
    expect(entry.properties.map((property) => property.name)).toEqual([
      "href",
      "target",
      "rel",
      "tone",
      "token",
      "tokens",
      "onSave",
    ]);
    expect(new Set(result.related?.map((related) => related.name))).toEqual(
      new Set(["ControlTone", "DesignTokens", "SaveHandler", "TokenScale"]),
    );
    expect(entry.properties.find((property) => property.name === "tone")?.type).toMatchObject({
      kind: "reference",
      name: "ControlTone",
      target: {
        name: "ControlTone",
        filePath: normalize(resolve(representativeFixturesDir, "controls.ts")),
      },
    });
    expect(entry.properties.find((property) => property.name === "token")?.type).toMatchObject({
      kind: "reference",
      name: "PublicTokenScale",
      target: {
        name: "TokenScale",
        filePath: normalize(resolve(representativeFixturesDir, "tokens.ts")),
      },
    });

    const enumEntry = result.related?.find((related) => related.name === "ControlTone");
    expect(enumEntry?.properties.map((property) => [property.name, property.type])).toEqual([
      [
        "Neutral",
        {
          kind: "literal",
          value: "0",
        },
      ],
      [
        "Accent",
        {
          kind: "literal",
          value: "4",
        },
      ],
      [
        "Danger",
        {
          kind: "literal",
          value: "'danger'",
        },
      ],
      [
        "Computed",
        {
          kind: "literal",
          value: "3",
        },
      ],
    ]);

    const callback = result.related?.find((related) => related.name === "SaveHandler")?.type;
    expect(callback?.kind).toBe("function");

    if (callback?.kind === "function") {
      expect(
        callback.parameters.map((parameter) => {
          return [parameter.name, parameter.rest, parameter.type.kind];
        }),
      ).toEqual([
        ["event", false, "object"],
        ["changes", true, "array"],
      ]);
    }
  });

  it.each([
    ["baseUrl", { baseUrl: "." }, "src/shared/base"],
    [
      "paths aliases",
      {
        baseUrl: ".",
        paths: { "@shared/*": ["src/shared/*"] },
      },
      "@shared/base",
    ],
  ])("Resolves imports through tsconfig %s", (_name, compilerOptions, specifier) => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ compilerOptions }),
      "src/shared/base.ts": "export interface BaseProps { id?: string }\n",
      "src/button.ts": `import type { BaseProps } from '${specifier}'\nexport interface ButtonProps extends BaseProps { label: string }`,
    });

    expect(
      propertyNames({
        root,
      }),
    ).toEqual(["id", "label"]);
  });

  it("Accepts POSIX-style and Windows-style file paths", () => {
    const root = writeProject({
      "src/button.ts": "export interface ButtonProps { label: string }\n",
    });
    const posixPath = normalize(join(root, "src", "button.ts"));
    const paths =
      process.platform === "win32" ? [posixPath, posixPath.replace(/\//g, "\\")] : [posixPath];

    for (const filePath of paths) {
      expect(
        generateDocs({
          filePath,
          typeName: "ButtonProps",
        }).entries[0].name,
      ).toBe("ButtonProps");
    }
  });

  const BASE = "export interface BaseProps { id?: string }\n";
  const DEFAULT_BASE = "export default interface BaseProps { id?: string }\n";
  const PRIVATE_BASE = "interface PrivateProps { secret: string }\n";
  const button = (importLine: string, parents: string): string => {
    return `${importLine}\nexport interface ButtonProps extends ${parents} { label: string }`;
  };

  it.each([
    [
      "explicit type re-exports",
      {
        "src/base.ts": BASE,
        "src/index.ts": "export type { BaseProps } from './base'\n",
      },
      button("import type { BaseProps } from './index'", "BaseProps"),
      ["id", "label"],
    ],
    [
      "default imports of default-exported declarations",
      { "src/base.ts": DEFAULT_BASE },
      button("import type BaseProps from './base'", "BaseProps"),
      ["id", "label"],
    ],
    [
      "aliased default re-exports",
      {
        "src/base.ts": DEFAULT_BASE,
        "src/index.ts": "export { default as PublicBaseProps } from './base'\n",
      },
      button("import type { PublicBaseProps } from './index'", "PublicBaseProps"),
      ["id", "label"],
    ],
    [
      "default re-exports of named types",
      {
        "src/base.ts": BASE,
        "src/index.ts": "export { BaseProps as default } from './base'\n",
      },
      button("import type BaseProps from './index'", "BaseProps"),
      ["id", "label"],
    ],
    [
      "aliased type re-exports behind star re-exports",
      {
        "src/base.ts": BASE,
        "src/nested.ts": "export type { BaseProps as PublicBaseProps } from './base'\n",
        "src/index.ts": "export * from './nested'\n",
      },
      button("import type { PublicBaseProps } from './index'", "PublicBaseProps"),
      ["id", "label"],
    ],
    [
      "local export lists without private declarations",
      {
        "src/base.ts":
          "interface BaseProps { id?: string }\ninterface PrivateProps { secret: string }\nexport { BaseProps }",
      },
      button("import type { BaseProps, PrivateProps } from './base'", "BaseProps, PrivateProps"),
      ["id", "label"],
    ],
    [
      "private declarations behind star re-exports",
      {
        "src/base.ts": PRIVATE_BASE,
        "src/index.ts": "export * from './base'\n",
      },
      button("import type { PrivateProps } from './index'", "PrivateProps"),
      ["label"],
    ],
    [
      "explicit re-exports of private declarations",
      {
        "src/base.ts": PRIVATE_BASE,
        "src/index.ts": "export type { PrivateProps } from './base'\n",
      },
      button("import type { PrivateProps } from './index'", "PrivateProps"),
      ["label"],
    ],
    [
      "imports of declarations the target module does not export",
      { "src/base.ts": PRIVATE_BASE },
      button("import type { PrivateProps } from './base'", "PrivateProps"),
      ["label"],
    ],
    [
      "named imports of default-only declarations",
      { "src/base.ts": "export default interface Props { id?: string }\n" },
      button("import type { Props } from './base'", "Props"),
      ["label"],
    ],
    [
      "default imports through star re-exports",
      {
        "src/base.ts": "export default interface Props { id?: string }\n",
        "src/barrel.ts": "export * from './base'\n",
      },
      button("import type Props from './barrel'", "Props"),
      ["label"],
    ],
  ])("Follows export visibility for %s", (_name, files, buttonSource, expected) => {
    const root = writeProject({
      ...files,
      "src/button.ts": buttonSource,
    });

    expect(
      propertyNames({
        root,
      }),
    ).toEqual(expected);
  });

  it("Keeps same-named related declarations from different files", () => {
    const root = writeProject({
      "src/first.ts": "export interface Options { first: string }\n",
      "src/second.ts": "export interface Options { second: number }\n",
      "src/button.ts": [
        "import type { Options as FirstOptions } from './first'",
        "import type { Options as SecondOptions } from './second'",
        "export interface ButtonProps {",
        "  first: FirstOptions",
        "  second: SecondOptions",
        "}",
      ].join("\n"),
    });
    const firstFile = normalize(join(root, "src", "first.ts"));
    const secondFile = normalize(join(root, "src", "second.ts"));

    const result = generateDocs({
      filePath: join(root, "src", "button.ts"),
      typeName: "ButtonProps",
    });
    expect(result.related?.map((entry) => [entry.name, normalize(entry.source.filePath)])).toEqual([
      ["Options", firstFile],
      ["Options", secondFile],
    ]);
    expect(result.entries[0].properties.map((prop) => prop.type)).toEqual([
      {
        kind: "reference",
        name: "FirstOptions",
        target: {
          name: "Options",
          filePath: firstFile,
        },
      },
      {
        kind: "reference",
        name: "SecondOptions",
        target: {
          name: "Options",
          filePath: secondFile,
        },
      },
    ]);
  });

  it.each([
    ["imports", "reference", ["label"], ["externalReference"]],
    ["imports", "ignore", ["label"], ["ignored"]],
    ["imports", "resolve", ["external", "label"], undefined],
    ["re-exports", "reference", ["label"], ["externalReference"]],
    ["re-exports", "ignore", ["label"], ["ignored"]],
    ["re-exports", "resolve", ["external", "label"], undefined],
  ] as const)("Handles external %s with externalTypes %s", (via, externalTypes, names, reasons) => {
    const specifier = via === "imports" ? "external-lib" : "./external";
    const root = writeProject({
      ...EXTERNAL_LIB,
      "src/external.ts": "export type { ExternalProps } from 'external-lib'\n",
      "src/button.ts": button(`import type { ExternalProps } from '${specifier}'`, "ExternalProps"),
    });
    const entry = generateDocs({
      filePath: join(root, "src", "button.ts"),
      typeName: "ButtonProps",
      config: { externalTypes },
    }).entries[0];

    expect(entry.properties.map((property) => property.name)).toEqual(names);
    expect(entry.heritage?.map((heritage) => heritage.reason)).toEqual(reasons);

    if (reasons) {
      expect(entry.heritage?.[0]).toMatchObject({
        source: {
          filePath: normalize(join(root, "src", "button.ts")),
          line: 2,
          column: 37,
        },
        target: {
          name: "ExternalProps",
          filePath: normalize(join(root, "node_modules", "external-lib", "index.d.ts")),
        },
      });
    }
  });

  it("Documents props picked from a package with their own metadata", () => {
    const root = writeProject({
      "node_modules/external-lib/package.json": JSON.stringify({ types: "index.d.ts" }),
      "node_modules/external-lib/index.d.ts": [
        "export interface Tone { value: string }",
        "export interface ExternalProps {",
        "  /** Color tone. */",
        "  readonly tone?: Tone",
        "  hidden: string",
        "}",
      ].join("\n"),
      "src/button.ts": [
        "import type { ExternalProps } from 'external-lib'",
        "export type ButtonProps = Pick<ExternalProps, 'tone'> & { label: string }",
      ].join("\n"),
    });
    const { properties } = generateDocs({
      filePath: join(root, "src", "button.ts"),
      typeName: "ButtonProps",
    }).entries[0];

    expect(properties).toMatchObject([
      {
        name: "tone",
        type: {
          kind: "reference",
          name: "Tone",
        },
        optional: true,
        readonly: true,
        description: "Color tone.",
        source: {
          filePath: normalize(join(root, "node_modules", "external-lib", "index.d.ts")),
          line: 4,
        },
      },
      { name: "label" },
    ]);
  });

  it("Describes a picked prop by every union branch that has it", () => {
    const root = writeProject({
      "node_modules/external-lib/package.json": JSON.stringify({ types: "index.d.ts" }),
      "node_modules/external-lib/index.d.ts":
        "export interface First { tone: string }\nexport interface Second { tone: number }\n",
      "src/button.ts": [
        "import type { First, Second } from 'external-lib'",
        "export type ButtonProps = (Second & { kind: 2 }) | (Pick<First, 'tone'> & { kind: 1 })",
      ].join("\n"),
    });
    const { properties } = generateDocs({
      filePath: join(root, "src", "button.ts"),
      typeName: "ButtonProps",
    }).entries[0];

    expect(properties.find(({ name }) => name === "tone")).toMatchObject({
      optional: false,
      type: {
        kind: "union",
        members: [{ name: "number" }, { name: "string" }],
      },
    });
  });

  it.each([
    [
      "unresolved",
      "button.ts",
      "export interface ButtonProps extends MissingProps { label: string }\n",
      {
        name: "MissingProps",
        reason: "unresolved",
        source: {
          line: 1,
          column: 37,
        },
      },
    ],
    [
      /* Presets match by where a type is declared, so a missing React type is just missing. */
      "unresolved qualified",
      "link.tsx",
      "export interface ButtonProps extends React.HTMLAttributes<HTMLAnchorElement> {\n  label: string\n}",
      {
        name: "React.HTMLAttributes",
        reason: "unresolved",
        source: {
          line: 1,
          column: 37,
        },
      },
    ],
  ])(
    "Preserves %s heritage references without expanding them",
    (_name, fileName, source, heritage) => {
      const root = writeProject({ [fileName]: source });
      const filePath = join(root, fileName);
      const entry = generateDocs({
        filePath,
        typeName: "ButtonProps",
      }).entries[0];

      expect(entry.properties.map((property) => property.name)).toEqual(["label"]);
      expect(entry.heritage).toEqual([
        {
          ...heritage,
          source: {
            ...heritage.source,
            filePath: normalize(filePath),
          },
        },
      ]);
    },
  );

  it("Resolves cross-file named aliases that wrap supported utility types", () => {
    const root = writeProject({
      "src/base.ts": [
        "export interface BaseButtonProps {",
        "  /** Visible label. */",
        "  label?: string",
        "  /** Disabled state. */",
        "  disabled?: boolean",
        "}",
      ].join("\n"),
      "src/button.ts":
        "import type { BaseButtonProps } from './base'\nexport type ButtonProps = Required<BaseButtonProps>",
    });

    const properties = generateDocs({
      filePath: join(root, "src", "button.ts"),
      typeName: "ButtonProps",
    }).entries[0].properties;
    expect(properties.map((property) => [property.name, property.optional])).toEqual([
      ["label", false],
      ["disabled", false],
    ]);
    expect(properties[0].source.filePath).toBe(normalize(join(root, "src", "base.ts")));
  });

  it("Resolves object-like union aliases with cross-file object members", () => {
    const root = writeProject({
      "src/shared.ts": [
        "import type { CSSProperties } from 'react'",
        "export type DOMProps = {",
        "  /** HTML style attribute. */",
        "  style?: CSSProperties",
        "  /** HTML class attribute. */",
        "  className?: string",
        "}",
      ].join("\n"),
      "src/component.ts": [
        "import type { PropsWithChildren } from 'react'",
        "import type { DOMProps } from './shared'",
        "type DisplayVariant = 'primary' | 'secondary'",
        "type BaseUnionProps = DOMProps & PropsWithChildren & {",
        "  /** Display variant. */",
        "  variant?: DisplayVariant",
        "}",
        "type SingleValueProps = BaseUnionProps & {",
        "  /**",
        "   * Single-value mode.",
        "   *",
        "   * @default false",
        "   */",
        "  multiple?: false",
        "  /** Controlled value. */",
        "  value?: string | null",
        "  /** Initial value. */",
        "  defaultValue?: string",
        "  /** Change handler. */",
        "  onChange?: (value: string | null) => void",
        "}",
        "type MultipleValueProps = BaseUnionProps & {",
        "  multiple: true",
        "  value?: string[]",
        "  defaultValue?: string[]",
        "  onChange?: (value: string[]) => void",
        "}",
        "export type UnionComponentProps = SingleValueProps | MultipleValueProps",
      ].join("\n"),
    });
    const componentFile = join(root, "src", "component.ts");

    const entry = generateDocs({
      filePath: componentFile,
      typeName: "UnionComponentProps",
    }).entries[0];
    const names = entry.properties.map((property) => property.name);
    expect(new Set(names)).toEqual(
      new Set(["className", "style", "variant", "multiple", "value", "defaultValue", "onChange"]),
    );
    expect(names).not.toContain("children");
    expect(names).not.toContain("__unresolved");
    expect(entry.type.kind).toBe("union");
    expect(entry.properties.find((property) => property.name === "multiple")?.defaultValue).toBe(
      "false",
    );
    expect(normalize(entry.source.filePath)).toBe(normalize(componentFile));
  });
});

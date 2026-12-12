import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocgenProject } from "../../src/index";

import { createProject, normalize, writeFiles, writeProject } from "../support/project.test-utils";
import {
  importCoreWithoutTypeScript,
  isTypeScriptLoaded,
} from "../support/typescript-load.test-utils";

type PropertyNamesOptions = {
  project: DocgenProject;
  sourceFile: string;
  typeName: string;
};

const propertyNames = (options: PropertyNamesOptions) => {
  const { project, sourceFile, typeName } = options;

  return project
    .getSchemaBuildResult({
      sourceFile,
      typeName,
    })
    ?.schema?.entries[0].properties.map((property) => property.name);
};

const BUTTON =
  "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { label: string }\n";

describe("[Integration] DocgenProject", () => {
  it("Returns the files that decide an import, including the missing ones tried first", () => {
    const root = writeProject({
      "consumer.ts": "export interface Consumer {}",
      "lib/index.ts": "export interface Props {}",
    });
    const fromFile = join(root, "consumer.ts");
    const project = createProject();

    const resolved = project.resolveImportedType({
      specifier: "./lib",
      importedName: "Props",
      fromFile,
    });
    expect(resolved.status).toBe("resolved");
    expect(resolved.deps).toEqual(
      expect.arrayContaining(["lib.ts", "lib/index.ts"].map((file) => normalize(join(root, file)))),
    );

    const missing = project.resolveImportedType({
      specifier: "./missing",
      importedName: "Props",
      fromFile,
    });
    expect(missing.status).toBe("moduleUnresolved");
    expect(missing.deps).toContain(normalize(join(root, "missing.ts")));
  });

  it("Builds schemas lazily and returns the cached result until invalidated", () => {
    const root = writeProject({
      "types.ts":
        "export type TokenName = 'primary' | 'secondary'\nexport interface ButtonProps { token: TokenName }",
    });
    const project = createProject();
    const request = {
      sourceFile: join(root, "types.ts"),
      typeName: "ButtonProps",
    };

    const first = project.getSchemaBuildResult(request);
    expect(first?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
    expect(first?.dependencies).toContain(normalize(request.sourceFile));

    expect(project.getSchemaBuildResult(request)).toBe(first);
    expect(
      project.getSchemaBuildResult({
        ...request,
        typeName: "MissingProps",
      }),
    ).toBeUndefined();
    expect(project.getSchemaBuildResult(request)).toBe(first);
  });

  it("Drops a schema whose source disappears and rebuilds it once repaired", () => {
    const root = writeProject({ "types.ts": "export interface ButtonProps { label: string }\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "ButtonProps",
      }),
    ).toEqual(["label"]);

    unlinkSync(typesFile);
    project.refreshFile(typesFile);
    expect(
      project.getSchemaBuildResult({
        sourceFile: typesFile,
        typeName: "ButtonProps",
      })?.schema,
    ).toBeUndefined();

    writeFileSync(typesFile, "export interface ButtonProps { repaired: boolean }\n");
    project.refreshFile(typesFile);
    const repaired = project.getSchemaBuildResult({
      sourceFile: typesFile,
      typeName: "ButtonProps",
    });
    expect(repaired?.schema?.entries[0].properties.map((property) => property.name)).toEqual([
      "repaired",
    ]);
    expect(
      project.getSchemaBuildResult({
        sourceFile: typesFile,
        typeName: "ButtonProps",
      })?.schema,
    ).toBe(repaired?.schema);
  });

  it("Reports source parse diagnostics until the file is repaired", () => {
    const root = writeProject({ "types.ts": "export interface BrokenProps { label: string\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    const request = {
      sourceFile: typesFile,
      typeName: "BrokenProps",
    };

    expect(project.getDiagnostics()).toEqual([]);
    expect(project.getSchemaBuildResult(request)).toMatchObject({
      schema: undefined,
      diagnostics: [
        {
          code: "source-parse-failed",
          filePath: normalize(typesFile),
        },
      ],
    });
    expect(project.getDiagnostics()).toEqual([
      expect.objectContaining({
        code: "source-parse-failed",
        filePath: normalize(typesFile),
      }),
    ]);

    writeFileSync(typesFile, "export interface BrokenProps { label: string }\n");
    project.refreshFile(typesFile);
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "BrokenProps",
      }),
    ).toEqual(["label"]);
    expect(project.getDiagnostics()).toEqual([]);
  });

  it("Reports a source file it cannot read and recovers when the file appears", () => {
    const root = writeProject({ "folder.ts/.keep": "" });
    const project = createProject();
    const missingFile = join(root, "missing.ts");
    const request = {
      sourceFile: missingFile,
      typeName: "Props",
    };

    expect(project.getSchemaBuildResult(request)).toMatchObject({
      schema: undefined,
      diagnostics: [
        {
          code: "source-file-missing",
          filePath: normalize(missingFile),
        },
      ],
    });
    expect(
      project.getSchemaBuildResult({
        sourceFile: join(root, "folder.ts"),
        typeName: "Props",
      }),
    ).toMatchObject({
      schema: undefined,
      diagnostics: [{ code: "source-read-failed" }],
    });

    writeFileSync(missingFile, "export interface Props { label: string }\n");
    expect(project.refreshFile(missingFile).affectedKeys).toEqual([
      project.getTypeKey({
        filePath: missingFile,
        typeName: "Props",
      }),
    ]);
    expect(
      propertyNames({
        project,
        sourceFile: missingFile,
        typeName: "Props",
      }),
    ).toEqual(["label"]);
  });

  it("Removes the key of a renamed type and reports a type that appears to those who asked", () => {
    const root = writeProject({ "types.ts": "export interface OldProps { label: string }\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    const oldKey = project.getTypeKey({
      filePath: typesFile,
      typeName: "OldProps",
    });
    const newKey = project.getTypeKey({
      filePath: typesFile,
      typeName: "NewProps",
    });
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "OldProps",
      }),
    ).toEqual(["label"]);
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "NewProps",
      }),
    ).toBeUndefined();

    writeFileSync(typesFile, "export interface NewProps { label: string }\n");
    const refresh = project.refreshFile(typesFile);

    expect(refresh.affectedKeys).toEqual([newKey, oldKey].sort());
    expect(
      project.getSchemaBuildResult({
        sourceFile: typesFile,
        typeName: "OldProps",
      }),
    ).toBeUndefined();
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "NewProps",
      }),
    ).toEqual(["label"]);
  });

  it("Does not report a type nobody asked for", () => {
    const root = writeProject({ "types.ts": "export interface Props { label: string }\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).toEqual(["label"]);

    writeFileSync(
      typesFile,
      "export interface Props { label: string }\nexport interface Other { value: string }\n",
    );
    expect(project.refreshFile(typesFile)).toEqual({
      kind: "source",
      affectedKeys: [],
    });
  });

  it("Reloads the project when a nearest tsconfig appears", () => {
    const root = writeProject({
      "shared/base.ts": "export interface Base { base: string }\n",
      "types.ts": "import type { Base } from '@shared'\nexport interface Props extends Base {}\n",
    });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).toEqual([]);

    const tsconfig = join(root, "tsconfig.json");
    writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { paths: { "@shared": ["./shared/base.ts"] } } }),
    );
    expect(project.refreshFile(tsconfig).kind).toBe("config");
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).toEqual(["base"]);
  });

  it.each<{
    name: string;
    files: Record<string, string>;
    steps: [string, string | null][];
    expected: string[];
  }>([
    {
      name: "a source dependency changes",
      files: {
        "base.ts": "export interface BaseProps { base: string }\n",
        "button.ts": BUTTON,
      },
      steps: [["base.ts", "export interface BaseProps { base: string; added: boolean }\n"]],
      expected: ["base", "added", "label"],
    },
    {
      name: "a referenced type is removed and restored",
      files: {
        "base.ts": "export interface BaseProps { base: string }\n",
        "button.ts": BUTTON,
      },
      steps: [
        ["base.ts", null],
        ["base.ts", "export interface BaseProps { restored: boolean }\n"],
      ],
      expected: ["restored", "label"],
    },
    {
      name: "a declaration-free barrel is removed and restored",
      files: {
        "src/base.ts": "export interface BaseProps { base: string }\n",
        "base.ts": "export type { BaseProps } from './src/base'\n",
        "button.ts": BUTTON,
      },
      steps: [
        ["base.ts", null],
        ["base.ts", "export type { BaseProps } from './src/base'\n"],
      ],
      expected: ["base", "label"],
    },
    {
      name: "a transitive heritage file without output properties changes",
      files: {
        "grand.ts": "export interface GrandProps {}\n",
        "base.ts":
          "import type { GrandProps } from './grand'\nexport interface BaseProps extends GrandProps {}\n",
        "button.ts": BUTTON,
      },
      steps: [["grand.ts", "export interface GrandProps { added: boolean }\n"]],
      expected: ["added", "label"],
    },
    {
      name: "a missing imported file is created",
      files: { "button.ts": BUTTON },
      steps: [["base.ts", "export interface BaseProps { base: string }\n"]],
      expected: ["base", "label"],
    },
  ])("Rebuilds a dependent schema when $name", ({ files, steps, expected }) => {
    const root = writeProject(files);
    const buttonFile = join(root, "button.ts");
    const project = createProject();
    const buttonKey = project.getTypeKey({
      filePath: buttonFile,
      typeName: "ButtonProps",
    });
    project.getSchemaBuildResult({
      sourceFile: buttonFile,
      typeName: "ButtonProps",
    });

    for (const [fileName, source] of steps) {
      const filePath = join(root, fileName);

      if (source === null) {
        unlinkSync(filePath);
      } else {
        writeFileSync(filePath, source);
      }

      expect(project.refreshFile(filePath).affectedKeys).toContain(buttonKey);
    }

    expect(
      propertyNames({
        project,
        sourceFile: buttonFile,
        typeName: "ButtonProps",
      }),
    ).toEqual(expected);
  });

  it("Refreshes related entries when an intermediate barrel changes or returns", () => {
    const root = writeProject({
      "b1.ts": "export interface B { first: string }",
      "b2.ts": "export interface B { second: number }",
      "barrel.ts": "export type { B } from './b1'",
      "a.ts": "import type { B } from './barrel'; export interface A { b: B }",
      "root.ts": "import type { A } from './a'; export interface Root { a: A }",
      "other.ts": "export interface Other { stable: boolean }",
    });
    const barrel = join(root, "barrel.ts");
    const rootRequest = {
      sourceFile: join(root, "root.ts"),
      typeName: "Root",
    };
    const otherRequest = {
      sourceFile: join(root, "other.ts"),
      typeName: "Other",
    };
    const project = createProject();
    const rootKey = project.getTypeKey({
      filePath: rootRequest.sourceFile,
      typeName: "Root",
    });
    const relatedB = () => {
      return project
        .getSchema(rootRequest)
        ?.related?.find((entry) => entry.name === "B")
        ?.properties.map((property) => property.name);
    };

    expect(project.getSchemaBuildResult(rootRequest)?.dependencies).toContain(normalize(barrel));
    const otherSchema = project.getSchema(otherRequest);

    writeFileSync(barrel, "export type { B } from './b2'");
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    expect(relatedB()).toEqual(["second"]);
    expect(project.getSchema(otherRequest)).toBe(otherSchema);

    unlinkSync(barrel);
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    writeFileSync(barrel, "export type { B } from './b1'");
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    expect(relatedB()).toEqual(["first"]);
  });

  it("Depends on the files a build went through", () => {
    const root = writeProject({
      "tokens.ts": "export type TokenName = 'primary' | 'secondary'\n",
      "index.ts": "export type { TokenName } from './tokens'\n",
      "button.ts":
        "import type { TokenName } from './index'\nexport interface ButtonProps { token?: TokenName }",
      "native.ts": "export interface AnchorProps {\n  /** Link target URL. */\n  href?: string\n}",
      "helper.ts":
        "import type { AnchorProps } from './native'\nexport type NativeProps<T extends 'a'> = T extends 'a' ? AnchorProps : {}",
      "link.ts":
        "import type { NativeProps } from './helper'\nexport type LinkProps = { label: string } & NativeProps<'a'>",
    });
    const project = createProject();
    const button = project.getSchemaBuildResult({
      sourceFile: join(root, "button.ts"),
      typeName: "ButtonProps",
    });
    const link = project.getSchemaBuildResult({
      sourceFile: join(root, "link.ts"),
      typeName: "LinkProps",
    });

    for (const file of ["index.ts", "tokens.ts"]) {
      expect(button?.dependencies).toContain(normalize(join(root, file)));
    }

    for (const file of ["helper.ts", "native.ts"]) {
      expect(link?.dependencies).toContain(normalize(join(root, file)));
    }
  });

  it("Refreshes semantic results after a source edit", () => {
    const root = writeProject({
      "types.ts":
        "declare function create(): { first: string }\nexport type Props = ReturnType<typeof create>\n",
    });
    const typesFile = join(root, "types.ts");
    const project = createProject();
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).toEqual(["first"]);

    writeFileSync(
      typesFile,
      "declare function create(): { second: number }\nexport type Props = ReturnType<typeof create>\n",
    );
    project.refreshFile(typesFile);
    expect(
      propertyNames({
        project,
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).toEqual(["second"]);
  });

  it("Resolves semantic types through the nearest tsconfig of each package", () => {
    const pkg = (name: string, prop: string) => {
      return {
        [`${name}/tsconfig.json`]: JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@model": [`model.ts`] },
          },
          include: ["*.ts"],
        }),
        [`${name}/model.ts`]: `export interface Model { ${prop}: string }\n`,
        [`${name}/index.ts`]:
          'import type { Model } from "@model";\ndeclare const createModel: () => Model;\nexport type Props = ReturnType<typeof createModel>;',
      };
    };
    const root = writeProject({
      ...pkg("package-a", "a"),
      ...pkg("package-b", "b"),
    });
    const project = createProject();

    expect(
      propertyNames({
        project,
        sourceFile: join(root, "package-a", "index.ts"),
        typeName: "Props",
      }),
    ).toEqual(["a"]);
    expect(
      propertyNames({
        project,
        sourceFile: join(root, "package-b", "index.ts"),
        typeName: "Props",
      }),
    ).toEqual(["b"]);
  });

  it("Reports invalid semantic tsconfig settings with the build", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: [123],
      }),
      "types.ts":
        "declare function create(): { label: string }\nexport type Props = ReturnType<typeof create>\n",
    });
    const project = createProject();

    expect(
      project.getSchemaBuildResult({
        sourceFile: join(root, "types.ts"),
        typeName: "Props",
      })?.diagnostics,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "tsconfig-invalid",
          filePath: normalize(join(root, "tsconfig.json")),
          cause: expect.stringContaining("include"),
        }),
      ]),
    );
  });

  it("Resolves an import again once a file it went through changes", () => {
    const root = writeProject({
      "a.ts": "export interface AProps { a: string }\n",
      "b.ts": "export interface AProps { b: string }\n",
      "index.ts": "export type { AProps } from './a'\n",
      "consumer.ts": "export {}\n",
    });
    const project = createProject();
    const options = {
      specifier: "./index",
      importedName: "AProps",
      fromFile: join(root, "consumer.ts"),
    };
    expect(project.resolveImportedType(options)).toMatchObject({
      filePath: normalize(join(root, "a.ts")),
    });

    writeFileSync(join(root, "index.ts"), "export type { AProps } from './b'\n");
    project.refreshFile(join(root, "index.ts"));

    expect(project.resolveImportedType(options)).toMatchObject({
      filePath: normalize(join(root, "b.ts")),
    });
  });

  it.each<{
    name: string;
    files: Record<string, string>;
    specifier: string;
    change: [file: string, source: string];
    reported?: string;
  }>([
    {
      name: "reports an imported type that lost its export",
      files: { "item.ts": "interface Item { a: string }\nexport type { Item }\n" },
      specifier: "./item",
      change: ["item.ts", "interface Item { a: string }\nexport {}\n"],
      reported: "item.ts",
    },
    {
      name: "reports an imported type a barrel now takes from another file",
      files: {
        "a.ts": "export interface Item { a: string }\n",
        "b.ts": "export interface Item { b: string }\n",
        "index.ts": "export type { Item } from './a'\n",
      },
      specifier: "./index",
      change: ["index.ts", "export type { Item } from './b'\n"],
      reported: "a.ts",
    },
    {
      name: "reports an imported type whose module a nearer file now provides",
      files: { "item/index.ts": "export interface Item { a: string }\n" },
      specifier: "./item",
      change: ["item.ts", "export interface Item { b: string }\n"],
      reported: "item/index.ts",
    },
    {
      name: "reports an imported type whose barrel a nearer file now feeds",
      files: {
        "item/index.ts": "export interface Item { a: string }\n",
        "api.ts": "export type { Item } from './item'\n",
      },
      specifier: "./api",
      change: ["item.ts", "export interface Item { b: string }\n"],
      reported: "item/index.ts",
    },
    {
      name: "reports an imported type whose star barrel a nearer file now feeds",
      files: {
        "item/index.ts": "export interface Item { a: string }\n",
        "api.ts": "export * from './item'\n",
      },
      specifier: "./api",
      change: ["item.ts", "export interface Item { b: string }\n"],
      reported: "item/index.ts",
    },
    {
      name: "reports nothing for an edit that keeps the import",
      files: { "item.ts": "export interface Item { a: string }\n" },
      specifier: "./item",
      change: ["item.ts", "export interface Item { a: string }\n// edited\n"],
    },
  ])("$name", ({ files, specifier, change, reported }) => {
    const root = writeProject({
      ...files,
      "consumer.ts": "export {}\n",
    });
    const project = createProject();
    project.resolveImportedType({
      specifier,
      importedName: "Item",
      fromFile: join(root, "consumer.ts"),
    });

    const [file, source] = change;
    writeFiles(root, { [file]: source });

    expect(project.refreshFile(join(root, file)).affectedKeys).toEqual(
      reported
        ? [
            project.getTypeKey({
              filePath: join(root, reported),
              typeName: "Item",
            }),
          ]
        : [],
    );
  });

  it.each([
    ["a file next to a directory index", "./base", "base/index.ts", "base.ts"],
    ["a source file next to a declaration file", "./base", "base.d.ts", "base.ts"],
    ["an earlier paths target", "@base", "base.ts", "generated/base.ts"],
  ])("Follows %s when it appears and disappears", (_name, specifier, original, nearer) => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: { "@base": ["./generated/base.ts", "./base.ts"] },
        },
      }),
      [original]: "export interface Base { first: string }\n",
      "props.ts": `import type { Base } from '${specifier}'\nexport interface Props extends Base {}\n`,
    });
    const project = createProject();
    const request = {
      sourceFile: join(root, "props.ts"),
      typeName: "Props",
    };
    const affectedKeys = [
      project.getTypeKey({
        filePath: request.sourceFile,
        typeName: request.typeName,
      }),
    ];
    const names = () => {
      return propertyNames({
        project,
        ...request,
      });
    };
    expect(names()).toEqual(["first"]);

    writeFiles(root, { [nearer]: "export interface Base { second: string }\n" });
    expect(project.refreshFile(join(root, nearer)).affectedKeys).toEqual(affectedKeys);
    expect(names()).toEqual(["second"]);

    unlinkSync(join(root, nearer));
    expect(project.refreshFile(join(root, nearer)).affectedKeys).toEqual(affectedKeys);
    expect(names()).toEqual(["first"]);
  });

  it("Keeps reporting imports that move after a global declaration changed", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
      "globals.d.ts": "declare const FIRST: string\n",
      "item.ts": "interface Item { a: string }\nexport type { Item }\n",
      "consumer.ts": "export {}\n",
    });
    const project = createProject();
    project.resolveImportedType({
      specifier: "./item",
      importedName: "Item",
      fromFile: join(root, "consumer.ts"),
    });
    project.getSchemaBuildResult({
      sourceFile: join(root, "item.ts"),
      typeName: "Item",
    });

    writeFiles(root, { "globals.d.ts": "declare const SECOND: string\n" });
    expect(project.refreshFile(join(root, "globals.d.ts")).affectedKeys).toEqual([]);

    writeFiles(root, { "item.ts": "interface Item { a: string }\nexport {}\n" });
    expect(project.refreshFile(join(root, "item.ts")).affectedKeys).toEqual([
      project.getTypeKey({
        filePath: join(root, "item.ts"),
        typeName: "Item",
      }),
    ]);
  });

  it("Loads a configured tsconfig only once asked for diagnostics", async () => {
    const root = writeProject({ "tsconfig.json": JSON.stringify({ include: [123] }) });
    const core = await importCoreWithoutTypeScript();
    const project = new core.DocgenProject({
      config: core.resolveConfig({ tsconfig: join(root, "tsconfig.json") }),
    });

    try {
      expect(isTypeScriptLoaded()).toBe(false);
      expect(project.getDiagnostics()).toEqual([
        expect.objectContaining({ code: "tsconfig-invalid" }),
      ]);
      expect(isTypeScriptLoaded()).toBe(true);
    } finally {
      project.dispose();
    }
  });

  it("Tracks custom and extended tsconfig files for atomic project refresh", () => {
    const root = writeProject({
      "base.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "custom.tsconfig.json": JSON.stringify({
        extends: "./base.json",
        include: ["*.ts"],
      }),
      "types.ts": "export interface Props { label: string }\n",
    });
    const baseConfig = join(root, "base.json");
    const typesFile = join(root, "types.ts");
    const project = createProject({ tsconfig: join(root, "custom.tsconfig.json") });
    const initial = project.getSchemaBuildResult({
      sourceFile: typesFile,
      typeName: "Props",
    });
    const key = project.getTypeKey({
      filePath: typesFile,
      typeName: "Props",
    });

    for (const config of ["custom.tsconfig.json", "base.json"]) {
      expect(initial?.dependencies).toContain(normalize(join(root, config)));
    }

    const unrelatedConfig = join(root, "tsconfig.json");
    writeFileSync(unrelatedConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    expect(project.refreshFile(unrelatedConfig).kind).toBe("source");
    expect(project.getDiagnostics()).toEqual([]);

    writeFileSync(baseConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    const refresh = project.refreshFile(baseConfig);
    expect(refresh.kind).toBe("config");
    expect(refresh.affectedKeys).toContain(key);
    expect(
      project.getSchemaBuildResult({
        sourceFile: typesFile,
        typeName: "Props",
      }),
    ).not.toBe(initial);
  });

  it("Scopes build diagnostics to the files each schema used", () => {
    const root = writeProject({
      "broken.ts": "export interface Broken {\n",
      "consumer.ts":
        "import type { Broken } from './broken'\nexport interface Consumer { value: Broken }\n",
      "clean.ts": "export interface Clean { label: string }\n",
    });
    const consumerFile = join(root, "consumer.ts");
    const project = createProject();

    expect(
      project
        .getSchemaBuildResult({
          sourceFile: consumerFile,
          typeName: "Consumer",
        })
        ?.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("source-parse-failed");
    expect(
      project.getSchemaBuildResult({
        sourceFile: join(root, "clean.ts"),
        typeName: "Clean",
      })?.diagnostics,
    ).toEqual([]);

    writeFileSync(join(root, "broken.ts"), "export interface Broken { fixed: boolean }\n");
    expect(project.refreshFile(join(root, "broken.ts")).affectedKeys).toContain(
      project.getTypeKey({
        filePath: consumerFile,
        typeName: "Consumer",
      }),
    );
    expect(project.getDiagnostics()).toEqual([]);
    expect(
      project.getSchemaBuildResult({
        sourceFile: consumerFile,
        typeName: "Consumer",
      })?.diagnostics,
    ).toEqual([]);
  });

  it("Rebuilds nothing for a script outside the program, however often it changes", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ include: ["src"] }),
      "src/a.ts": "export interface A { a: string }\n",
      "src/b.ts": "export interface B { b: string }\n",
      "tools/x.cjs": "module.exports = {}\n",
    });
    let builds = 0;
    const project = createProject({
      propFilter: () => {
        builds += 1;

        return true;
      },
    });

    for (const typeName of ["A", "B"]) {
      project.getSchema({
        sourceFile: join(root, "src", `${typeName.toLowerCase()}.ts`),
        typeName,
      });
    }

    builds = 0;

    for (const content of [
      "module.exports = 1\n",
      "module.exports = 2\n",
      "module.exports = 3\n",
    ]) {
      writeFileSync(join(root, "tools", "x.cjs"), content);
      expect(project.refreshFile(join(root, "tools", "x.cjs")).affectedKeys).toEqual([]);
    }

    expect(builds).toBe(0);
  });

  describe("Targets the tsconfig does not list", () => {
    const outsideProject = (files: Record<string, string>, tsconfig = "{}") => {
      const root = writeProject({
        "src/.keep": "",
        "tsconfig.json": tsconfig,
        ...files,
      });

      return {
        root,
        tsconfig: join(root, "tsconfig.json"),
      };
    };

    it.each(["types.ts", "types.d.ts"])("Are preserved across config refresh in %s", (fileName) => {
      const { root, tsconfig } = outsideProject(
        { [`extras/${fileName}`]: "export interface OutsideProps { label: string }\n" },
        JSON.stringify({ compilerOptions: { strict: true } }),
      );
      const target = join(root, "extras", fileName);
      const project = createProject({ tsconfig });
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["label"]);
      const key = project.getTypeKey({
        filePath: target,
        typeName: "OutsideProps",
      });
      const request = {
        sourceFile: target,
        typeName: "OutsideProps",
      };
      const before = project.getSchema(request);

      writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { strict: false } }));
      const refresh = project.refreshFile(tsconfig);
      expect(refresh.kind).toBe("config");
      expect(refresh.affectedKeys).toContain(key);
      const rebuilt = project.getSchema(request);
      expect(rebuilt).not.toBe(before);
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["label"]);
      expect(project.getSchema(request)).toBe(rebuilt);
    });

    it("Are each rebuilt by a config refresh", () => {
      const { root, tsconfig } = outsideProject({
        "extras/types.ts":
          "export interface URLProps { first: string }\nexport interface UrlProps { second: number }\ninterface UnusedProps { unused: boolean }\n",
      });
      const target = join(root, "extras", "types.ts");
      const project = createProject({ tsconfig });
      const requests = ["URLProps", "UrlProps"].map((typeName) => {
        return {
          sourceFile: target,
          typeName,
        };
      });
      const before = requests.map((request) => project.getSchema(request));
      expect(before.every(Boolean)).toBe(true);

      expect(project.refreshFile(tsconfig).affectedKeys).toEqual(
        requests
          .map(({ typeName }) => {
            return project.getTypeKey({
              filePath: target,
              typeName,
            });
          })
          .sort(),
      );
      requests.forEach((request, index) => {
        expect(project.getSchema(request)).not.toBe(before[index]);
      });
    });

    it("Are removed when deleted before config refresh", () => {
      const { root, tsconfig } = outsideProject({
        "extras/types.ts": "export interface OutsideProps { label: string }\n",
      });
      const target = join(root, "extras", "types.ts");
      const project = createProject({ tsconfig });
      project.getSchemaBuildResult({
        sourceFile: target,
        typeName: "OutsideProps",
      });
      const key = project.getTypeKey({
        filePath: target,
        typeName: "OutsideProps",
      });

      unlinkSync(target);
      expect(project.refreshFile(tsconfig).affectedKeys).toContain(key);
      expect(
        project.getSchemaBuildResult({
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toMatchObject({
        schema: undefined,
        diagnostics: [{ code: "source-file-missing" }],
      });
    });

    it("Restore current alias resolution and dependency tracking", () => {
      const tsconfigFor = (path: string) => {
        return JSON.stringify({
          extends: "./base.json",
          compilerOptions: { paths: { "@base": [path] } },
        });
      };
      const { root, tsconfig } = outsideProject(
        {
          "base.json": JSON.stringify({ compilerOptions: { baseUrl: "." } }),
          "src/first.ts": "export interface BaseProps { first: string }\n",
          "src/second.ts": "export interface BaseProps { second: number }\n",
          "extras/types.ts":
            "import type { BaseProps } from '@base'\nexport interface OutsideProps extends BaseProps { label: string }\n",
        },
        tsconfigFor("src/first.ts"),
      );
      const target = join(root, "extras", "types.ts");
      const project = createProject({ tsconfig });
      const key = project.getTypeKey({
        filePath: target,
        typeName: "OutsideProps",
      });
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["first", "label"]);

      writeFileSync(tsconfig, tsconfigFor("src/second.ts"));
      const configRefresh = project.refreshFile(tsconfig);
      expect(configRefresh.kind).toBe("config");
      expect(configRefresh.affectedKeys).toContain(key);
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["second", "label"]);

      writeFiles(root, {
        "src/second.ts": "export interface BaseProps { second: number; added: boolean }\n",
      });
      expect(project.refreshFile(join(root, "src", "second.ts")).affectedKeys).toContain(key);
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["second", "added", "label"]);

      writeFiles(root, {
        "base.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            strict: false,
          },
        }),
      });
      expect(project.refreshFile(join(root, "base.json")).kind).toBe("config");
      expect(
        propertyNames({
          project,
          sourceFile: target,
          typeName: "OutsideProps",
        }),
      ).toEqual(["second", "added", "label"]);
    });
  });
});

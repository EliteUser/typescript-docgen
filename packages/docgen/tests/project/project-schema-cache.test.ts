import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocgenProject } from "../../src/index";

import { createProject, normalize, writeFiles, writeProject } from "../support/project";

const propertyNames = (project: DocgenProject, sourceFile: string, typeName: string) =>
  project
    .getSchemaBuildResult({ sourceFile, typeName })
    ?.schema?.entries[0].properties.map((property) => property.name);

const BUTTON =
  "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { label: string }\n";

describe("DocgenProject", () => {
  it("keeps resolved dependencies separate from missing-module recovery candidates", () => {
    const root = writeProject({ "consumer.ts": "export interface Consumer {}" });
    const fromFile = join(root, "consumer.ts");
    const project = createProject(root);

    expect(
      project.resolveImportedTypeDependencies({
        specifier: "./missing",
        importedName: "Props",
        fromFile,
      }),
    ).toEqual([]);
    expect(project.resolveMissingImportCandidates({ specifier: "./missing", fromFile })).toContain(
      normalize(join(root, "missing.ts")),
    );
  });

  it("builds schemas lazily and returns the cached result until invalidated", () => {
    const root = writeProject({
      "types.ts":
        "export type TokenName = 'primary' | 'secondary'\nexport interface ButtonProps { token: TokenName }",
    });
    const project = createProject(root);
    const request = { sourceFile: join(root, "types.ts"), typeName: "ButtonProps" };

    const first = project.getSchemaBuildResult(request);
    expect(first).toMatchObject({ fallbackReason: "staticResolved", rebuilt: true });
    expect(first?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
    expect(first?.dependencyRecords.map((record) => record.kind)).toEqual(
      expect.arrayContaining(["schemaOwner", "entrySource", "relatedEntrySource"]),
    );

    const second = project.getSchemaBuildResult(request);
    expect(second?.rebuilt).toBe(false);
    expect(second?.schema).toBe(first?.schema);
    expect(second?.dependencyRecords).toBe(first?.dependencyRecords);
    expect(project.getSchemaBuildResult({ ...request, typeName: "MissingProps" })).toBeUndefined();
    expect(project.getSchemaBuildResult(request)?.rebuilt).toBe(false);
  });

  it.each([
    ["indexOnly", []],
    ["eagerPublic", ["TokenName", "PublicProps"]],
    ["eagerAll", ["TokenName", "PublicProps", "InternalProps"]],
  ] as const)("applies the %s startup policy", (buildMode, startupNames) => {
    const root = writeProject({
      "types.ts": [
        "export type TokenName = 'primary' | 'secondary'",
        "export interface PublicProps { token: TokenName }",
        "interface InternalProps { value: string }",
      ].join("\n"),
    });
    const eager = createProject(root, {}, buildMode);

    expect(new Set(eager.initialize(root).map((result) => result.schema?.entries[0].name))).toEqual(
      new Set(startupNames),
    );
    expect(propertyNames(eager, join(root, "types.ts"), "InternalProps")).toEqual(["value"]);
  });

  it("drops a schema whose source disappears and rebuilds it once repaired", () => {
    const root = writeProject({ "types.ts": "export interface ButtonProps { label: string }\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject(root);
    expect(propertyNames(project, typesFile, "ButtonProps")).toEqual(["label"]);

    unlinkSync(typesFile);
    project.refreshFile(typesFile);
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "ButtonProps" })?.schema,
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
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "ButtonProps" })?.schema,
    ).toBe(repaired?.schema);
  });

  it("reports source parse diagnostics until the file is repaired", () => {
    const root = writeProject({ "types.ts": "export interface BrokenProps { label: string\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject(root);

    expect(project.getDiagnostics()).toEqual([
      expect.objectContaining({ code: "source-parse-failed", filePath: normalize(typesFile) }),
    ]);

    writeFileSync(typesFile, "export interface RecoveredProps { label: string }\n");
    project.refreshFile(typesFile);
    expect(propertyNames(project, typesFile, "RecoveredProps")).toEqual(["label"]);
    expect(project.getDiagnostics()).toEqual([]);
  });

  it("removes keys of a type renamed in a processed file", () => {
    const root = writeProject({ "types.ts": "export interface OldProps { label: string }\n" });
    const typesFile = join(root, "types.ts");
    const project = createProject(root);
    const oldKey = project.getTypeKey({ filePath: typesFile, typeName: "OldProps" });
    expect(propertyNames(project, typesFile, "OldProps")).toEqual(["label"]);

    writeFileSync(typesFile, "export interface NewProps { label: string }\n");
    const refresh = project.refreshFile(typesFile);
    const newKey = project.getTypeKey({ filePath: typesFile, typeName: "NewProps" });

    expect(refresh.removedKeys).toEqual([oldKey]);
    expect(refresh.affectedKeys).toEqual([newKey, oldKey].sort());
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "OldProps" }),
    ).toBeUndefined();
    expect(propertyNames(project, typesFile, "NewProps")).toEqual(["label"]);
  });

  it.each<{
    name: string;
    files: Record<string, string>;
    steps: [string, string | null][];
    expected: string[];
  }>([
    {
      name: "a source dependency changes",
      files: { "base.ts": "export interface BaseProps { base: string }\n", "button.ts": BUTTON },
      steps: [["base.ts", "export interface BaseProps { base: string; added: boolean }\n"]],
      expected: ["base", "added", "label"],
    },
    {
      name: "a referenced type is removed and restored",
      files: { "base.ts": "export interface BaseProps { base: string }\n", "button.ts": BUTTON },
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
  ])("rebuilds a dependent schema when $name", ({ files, steps, expected }) => {
    const root = writeProject(files);
    const buttonFile = join(root, "button.ts");
    const project = createProject(root);
    const buttonKey = project.getTypeKey({ filePath: buttonFile, typeName: "ButtonProps" });
    project.getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" });

    for (const [fileName, source] of steps) {
      const filePath = join(root, fileName);
      if (source === null) unlinkSync(filePath);
      else writeFileSync(filePath, source);
      expect(project.refreshFile(filePath).affectedKeys).toContain(buttonKey);
    }
    expect(propertyNames(project, buttonFile, "ButtonProps")).toEqual(expected);
  });

  it("refreshes related entries when an intermediate barrel changes or returns", () => {
    const root = writeProject({
      "b1.ts": "export interface B { first: string }",
      "b2.ts": "export interface B { second: number }",
      "barrel.ts": "export type { B } from './b1'",
      "a.ts": "import type { B } from './barrel'; export interface A { b: B }",
      "root.ts": "import type { A } from './a'; export interface Root { a: A }",
      "other.ts": "export interface Other { stable: boolean }",
    });
    const barrel = join(root, "barrel.ts");
    const rootRequest = { sourceFile: join(root, "root.ts"), typeName: "Root" };
    const otherRequest = { sourceFile: join(root, "other.ts"), typeName: "Other" };
    const project = createProject(root);
    const rootKey = project.getTypeKey({ filePath: rootRequest.sourceFile, typeName: "Root" });
    const relatedB = () =>
      project
        .getSchema(rootRequest)
        ?.related?.find((entry) => entry.name === "B")
        ?.properties.map((property) => property.name);

    expect(
      project.getSchemaBuildResult(rootRequest)?.dependencyRecords.map((record) => record.filePath),
    ).toContain(normalize(barrel));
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

  it("records resolver traces and semantic property sources as dependencies", () => {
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
    const project = createProject(root);
    const button = project.getSchemaBuildResult({
      sourceFile: join(root, "button.ts"),
      typeName: "ButtonProps",
    });
    const link = project.getSchemaBuildResult({
      sourceFile: join(root, "link.ts"),
      typeName: "LinkProps",
    });
    const trace = {
      kind: "resolverTrace",
      entryName: "ButtonProps",
      referencedName: "TokenName",
      targetName: "TokenName",
    };

    expect(button?.dependencyRecords).toContainEqual({
      ...trace,
      filePath: normalize(join(root, "index.ts")),
    });
    expect(button?.dependencyRecords).toContainEqual({
      ...trace,
      filePath: normalize(join(root, "tokens.ts")),
    });
    expect(button?.dependencyRecords).toContainEqual(
      expect.objectContaining({
        kind: "staticReference",
        filePath: normalize(join(root, "tokens.ts")),
        referencedName: "TokenName",
      }),
    );
    expect(link?.fallbackReason).toBe("semanticFallbackSucceeded");
    expect(link?.dependencyRecords).toContainEqual({
      kind: "propertySource",
      filePath: normalize(join(root, "native.ts")),
      entryName: "LinkProps",
      propertyName: "href",
    });
  });

  it("refreshes semantic results after a source edit", () => {
    const root = writeProject({
      "types.ts":
        "declare function create(): { first: string }\nexport type Props = ReturnType<typeof create>\n",
    });
    const typesFile = join(root, "types.ts");
    const project = createProject(root);
    expect(propertyNames(project, typesFile, "Props")).toEqual(["first"]);

    writeFileSync(
      typesFile,
      "declare function create(): { second: number }\nexport type Props = ReturnType<typeof create>\n",
    );
    project.refreshFile(typesFile);
    expect(propertyNames(project, typesFile, "Props")).toEqual(["second"]);
  });

  it("resolves semantic types through the nearest tsconfig of each package", () => {
    const pkg = (name: string, prop: string) => ({
      [`${name}/tsconfig.json`]: JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@model": [`model.ts`] } },
        include: ["*.ts"],
      }),
      [`${name}/model.ts`]: `export interface Model { ${prop}: string }\n`,
      [`${name}/index.ts`]:
        'import type { Model } from "@model";\ndeclare const createModel: () => Model;\nexport type Props = ReturnType<typeof createModel>;',
    });
    const root = writeProject({ ...pkg("package-a", "a"), ...pkg("package-b", "b") });
    const project = createProject(root);

    expect(propertyNames(project, join(root, "package-a", "index.ts"), "Props")).toEqual(["a"]);
    expect(propertyNames(project, join(root, "package-b", "index.ts"), "Props")).toEqual(["b"]);
  });

  it("reports invalid semantic tsconfig settings with the build", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, include: [123] }),
      "types.ts":
        "declare function create(): { label: string }\nexport type Props = ReturnType<typeof create>\n",
    });
    const project = createProject(root);

    expect(
      project.getSchemaBuildResult({ sourceFile: join(root, "types.ts"), typeName: "Props" })
        ?.diagnostics,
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

  it("tracks custom and extended tsconfig files for atomic project refresh", () => {
    const root = writeProject({
      "base.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "custom.tsconfig.json": JSON.stringify({ extends: "./base.json", include: ["*.ts"] }),
      "types.ts": "export interface Props { label: string }\n",
    });
    const baseConfig = join(root, "base.json");
    const typesFile = join(root, "types.ts");
    const project = createProject(root, { tsconfig: join(root, "custom.tsconfig.json") });
    const initial = project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "Props" });
    const key = project.getTypeKey({ filePath: typesFile, typeName: "Props" });

    for (const config of ["custom.tsconfig.json", "base.json"]) {
      expect(initial?.dependencyRecords).toContainEqual({
        kind: "projectConfig",
        filePath: normalize(join(root, config)),
      });
    }

    const unrelatedConfig = join(root, "tsconfig.json");
    writeFileSync(unrelatedConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    expect(project.refreshFile(unrelatedConfig).kind).toBe("source");
    expect(project.getDiagnostics()).toEqual([]);

    writeFileSync(baseConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    const refresh = project.refreshFile(baseConfig);
    expect(refresh.kind).toBe("config");
    expect(refresh.affectedKeys).toContain(key);
    expect(refresh.buildResults.some((result) => result.key === key)).toBe(true);
  });

  it("scopes build diagnostics to the files each schema used", () => {
    const root = writeProject({
      "broken.ts": "export interface Broken {\n",
      "consumer.ts":
        "import type { Broken } from './broken'\nexport interface Consumer { value: Broken }\n",
      "clean.ts": "export interface Clean { label: string }\n",
    });
    const consumerFile = join(root, "consumer.ts");
    const project = createProject(root);

    expect(
      project
        .getSchemaBuildResult({ sourceFile: consumerFile, typeName: "Consumer" })
        ?.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("source-parse-failed");
    expect(
      project.getSchemaBuildResult({ sourceFile: join(root, "clean.ts"), typeName: "Clean" })
        ?.diagnostics,
    ).toEqual([]);

    writeFileSync(join(root, "broken.ts"), "export interface Broken { fixed: boolean }\n");
    expect(project.refreshFile(join(root, "broken.ts")).affectedKeys).toContain(
      project.getTypeKey({ filePath: consumerFile, typeName: "Consumer" }),
    );
    expect(project.getDiagnostics()).toEqual([]);
    expect(
      project.getSchemaBuildResult({ sourceFile: consumerFile, typeName: "Consumer" })?.diagnostics,
    ).toEqual([]);
  });

  it("does not index created files excluded by configuration", () => {
    const root = writeProject({ "button.ts": "export interface ButtonProps { label: string }\n" });
    const project = createProject(root, {}, "eagerAll");
    const testFile = join(root, "button.test.ts");
    writeFileSync(testFile, "export interface Fixture { value: string }\n");

    const refresh = project.refreshFile(testFile);
    expect(refresh.affectedKeys).toEqual([]);
    expect(refresh.buildResults).toEqual([]);
  });

  describe("outside-scan targets", () => {
    const outsideProject = (files: Record<string, string>, tsconfig = "{}") => {
      const root = writeProject({ "src/.keep": "", "tsconfig.json": tsconfig, ...files });
      return { root, tsconfig: join(root, "tsconfig.json") };
    };
    const config = (tsconfig: string) => ({ include: ["src/**/*.ts"], tsconfig });

    it.each(["types.ts", "types.d.ts"])("are preserved across config refresh in %s", (fileName) => {
      const { root, tsconfig } = outsideProject(
        { [`extras/${fileName}`]: "export interface OutsideProps { label: string }\n" },
        JSON.stringify({ compilerOptions: { strict: true } }),
      );
      const target = join(root, "extras", fileName);
      const project = createProject(root, config(tsconfig));
      expect(project.initialize(root)).toEqual([]);
      expect(propertyNames(project, target, "OutsideProps")).toEqual(["label"]);
      const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });

      writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { strict: false } }));
      const refresh = project.refreshFile(tsconfig);
      expect(refresh.kind).toBe("config");
      expect(refresh.affectedKeys).toContain(key);
      expect(refresh.removedKeys).not.toContain(key);
      const rebuilt = refresh.buildResults.filter((result) => result.key === key);
      expect(rebuilt).toHaveLength(1);
      expect(rebuilt[0].rebuilt).toBe(true);
      expect(rebuilt[0].schema?.entries[0].properties.map((property) => property.name)).toEqual([
        "label",
      ]);

      const hit = project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" });
      expect(hit?.rebuilt).toBe(false);
      expect(hit?.schema).toBe(rebuilt[0].schema);
    });

    it("are rebuilt once in key order without building unrelated lazy types", () => {
      const { root, tsconfig } = outsideProject({
        "extras/types.ts":
          "export interface URLProps { first: string }\nexport interface UrlProps { second: number }\ninterface UnusedProps { unused: boolean }\n",
      });
      const target = join(root, "extras", "types.ts");
      const project = createProject(root, config(tsconfig));
      for (const typeName of ["URLProps", "UrlProps"]) {
        expect(
          project.getSchemaBuildResult({ sourceFile: target, typeName })?.schema,
        ).toBeDefined();
      }

      expect(project.refreshFile(tsconfig).buildResults.map((result) => result.key)).toEqual(
        ["URLProps", "UrlProps"]
          .map((typeName) => project.getTypeKey({ filePath: target, typeName }))
          .sort(),
      );
    });

    it("are removed when deleted before config refresh", () => {
      const { root, tsconfig } = outsideProject({
        "extras/types.ts": "export interface OutsideProps { label: string }\n",
      });
      const target = join(root, "extras", "types.ts");
      const project = createProject(root, config(tsconfig));
      project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" });
      const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });

      unlinkSync(target);
      const refresh = project.refreshFile(tsconfig);
      expect(refresh.removedKeys).toContain(key);
      expect(refresh.buildResults.some((result) => result.key === key)).toBe(false);
      expect(
        project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" }),
      ).toBeUndefined();
    });

    it("restore current alias resolution and dependency tracking", () => {
      const tsconfigFor = (path: string) =>
        JSON.stringify({ extends: "./base.json", compilerOptions: { paths: { "@base": [path] } } });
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
      const project = createProject(root, config(tsconfig));
      const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });
      expect(propertyNames(project, target, "OutsideProps")).toEqual(["first", "label"]);

      writeFileSync(tsconfig, tsconfigFor("src/second.ts"));
      const configRefresh = project.refreshFile(tsconfig);
      expect(configRefresh.kind).toBe("config");
      expect(configRefresh.removedKeys).not.toContain(key);
      expect(
        configRefresh.buildResults
          .find((result) => result.key === key)
          ?.schema?.entries[0].properties.map((property) => property.name),
      ).toEqual(["second", "label"]);
      expect(propertyNames(project, target, "OutsideProps")).toEqual(["second", "label"]);

      writeFiles(root, {
        "src/second.ts": "export interface BaseProps { second: number; added: boolean }\n",
      });
      expect(project.refreshFile(join(root, "src", "second.ts")).affectedKeys).toContain(key);
      expect(propertyNames(project, target, "OutsideProps")).toEqual(["second", "added", "label"]);

      writeFiles(root, {
        "base.json": JSON.stringify({ compilerOptions: { baseUrl: ".", strict: false } }),
      });
      expect(project.refreshFile(join(root, "base.json")).kind).toBe("config");
      expect(propertyNames(project, target, "OutsideProps")).toEqual(["second", "added", "label"]);
    });

    it.each(["eagerPublic", "eagerAll"] as const)(
      "keep the %s startup policy when restored",
      (buildMode) => {
        const { root, tsconfig } = outsideProject({
          "extras/types.ts":
            "export interface PublicProps { label: string }\ninterface LocalProps { hidden: boolean }\n",
        });
        const target = join(root, "extras", "types.ts");
        const project = createProject(root, config(tsconfig), buildMode);
        project.getSchemaBuildResult({ sourceFile: target, typeName: "PublicProps" });

        const keys = project.refreshFile(tsconfig).buildResults.map((result) => result.key);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys).toContain(project.getTypeKey({ filePath: target, typeName: "PublicProps" }));
        expect(
          keys.includes(project.getTypeKey({ filePath: target, typeName: "LocalProps" })),
        ).toBe(buildMode === "eagerAll");
      },
    );
  });
});

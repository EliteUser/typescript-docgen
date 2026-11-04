import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DocgenProject, resolveConfig } from "../../src/index";
import { ProjectSchemaCache } from "../../src/project/project-schema-cache";
import { ProjectTypeIndex } from "../../src/project/project-type-index";
import { TypeResolver } from "../../src/resolver/resolver";

describe("ProjectSchemaCache", () => {
  it("keeps resolved dependencies separate from missing-module recovery candidates", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-missing-import-candidates-"));
    const fromFile = join(root, "consumer.ts");
    writeFileSync(fromFile, "export interface Consumer {}");
    const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
    project.initialize(root);
    expect(
      project.resolveImportedTypeDependencies({
        specifier: "./missing",
        importedName: "Props",
        fromFile,
      }),
    ).toEqual([]);
    expect(project.resolveMissingImportCandidates({ specifier: "./missing", fromFile })).toContain(
      join(root, "missing.ts").replace(/\\/g, "/"),
    );
    project.dispose();
  });

  it("builds schemas lazily without Vite registry hooks", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-schema-cache-lazy-"));
    const typesFile = join(root, "types.ts");

    writeFileSync(
      typesFile,
      [
        "export type TokenName = 'primary' | 'secondary'",
        "export interface ButtonProps {",
        "  token: TokenName",
        "}",
      ].join("\n"),
    );

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const index = new ProjectTypeIndex({
      config,
      resolver,
      configHash: "cache",
      buildMode: "indexOnly",
    });
    const cache = new ProjectSchemaCache({ config, resolver });
    const entries = index.initialize(root);

    expect(entries.map((entry) => cache.register(entry)).filter(Boolean)).toEqual([]);

    const key = index.getTypeKey({ filePath: typesFile, typeName: "ButtonProps" });
    const firstResult = cache.ensureSchema(key);

    expect(firstResult?.schema?.entries[0].name).toBe("ButtonProps");
    expect(firstResult?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
    expect(firstResult?.fallbackReason).toBe("staticResolved");
    expect(firstResult?.dependencyRecords.map((record) => record.kind)).toEqual(
      expect.arrayContaining(["schemaOwner", "entrySource", "relatedEntrySource"]),
    );
    expect(firstResult?.rebuilt).toBe(true);

    const secondResult = cache.ensureSchema(key);

    expect(secondResult?.schema).toBe(firstResult?.schema);
    expect(secondResult?.dependencyRecords).toBe(firstResult?.dependencyRecords);
    expect(secondResult?.rebuilt).toBe(false);
  });

  it("eagerly builds startup entries from project index policy", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-schema-cache-eager-"));
    const typesFile = join(root, "types.ts");

    writeFileSync(
      typesFile,
      [
        "export type TokenName = 'primary' | 'secondary'",
        "export interface PublicProps { token: TokenName }",
        "interface InternalProps { value: string }",
      ].join("\n"),
    );

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const index = new ProjectTypeIndex({
      config,
      resolver,
      configHash: "cache",
      buildMode: "eagerPublic",
    });
    const cache = new ProjectSchemaCache({ config, resolver });
    const buildResults = index
      .initialize(root)
      .map((entry) => cache.register(entry))
      .filter((result) => result !== undefined);

    expect(buildResults.map((result) => result.schema?.entries[0]?.name)).toEqual([
      "TokenName",
      "PublicProps",
    ]);
    expect(buildResults[1]?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);

    const internalKey = index.getTypeKey({ filePath: typesFile, typeName: "InternalProps" });

    expect(cache.ensureSchema(internalKey)?.schema?.entries[0]?.name).toBe("InternalProps");
  });

  it("rebuilds cached schemas with the shared resolver after invalidation", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-schema-cache-rebuild-"));
    const typesFile = join(root, "types.ts");

    writeFileSync(typesFile, "export interface ButtonProps { label: string }\n");

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const index = new ProjectTypeIndex({
      config,
      resolver,
      configHash: "cache",
      buildMode: "indexOnly",
    });
    const cache = new ProjectSchemaCache({ config, resolver });

    for (const entry of index.initialize(root)) {
      cache.register(entry);
    }

    const key = index.getTypeKey({ filePath: typesFile, typeName: "ButtonProps" });
    expect(cache.ensureSchema(key)?.schema?.entries[0].properties.map((prop) => prop.name)).toEqual(
      ["label"],
    );

    writeFileSync(typesFile, "export interface ButtonProps { label: string; disabled: boolean }\n");
    resolver.invalidateFile(typesFile);

    expect(cache.rebuildEntry(key)?.schema?.entries[0].properties.map((prop) => prop.name)).toEqual(
      ["label", "disabled"],
    );
  });

  it("clears stale schema state when a cached source can no longer be parsed", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-schema-cache-missing-"));
    const typesFile = join(root, "types.ts");

    writeFileSync(typesFile, "export interface ButtonProps { label: string }\n");

    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const index = new ProjectTypeIndex({
      config,
      resolver,
      configHash: "cache",
      buildMode: "indexOnly",
    });
    const cache = new ProjectSchemaCache({ config, resolver });

    for (const entry of index.initialize(root)) {
      cache.register(entry);
    }

    const key = index.getTypeKey({ filePath: typesFile, typeName: "ButtonProps" });
    expect(cache.ensureSchema(key)?.schema?.entries[0].name).toBe("ButtonProps");

    unlinkSync(typesFile);
    resolver.invalidateFile(typesFile);

    const result = cache.rebuildEntry(key);

    expect(result?.rebuilt).toBe(true);
    expect(result?.schema).toBeUndefined();
    writeFileSync(typesFile, "export interface ButtonProps { repaired: boolean }\n");
    resolver.invalidateFile(typesFile);
    const repaired = cache.ensureSchema(key);
    expect(repaired?.rebuilt).toBe(true);
    expect(repaired?.schema?.entries[0].properties.map((property) => property.name)).toEqual([
      "repaired",
    ]);
    expect(cache.ensureSchema(key)?.schema).toBe(repaired?.schema);
  });

  it("clears stale facade cache entries when a processed file changes type names", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-stale-cache-"));
    const typesFile = join(root, "types.ts");

    writeFileSync(typesFile, "export interface OldProps { label: string }\n");

    const config = resolveConfig();
    const project = new DocgenProject({
      config,
      configHash: "cache",
      buildMode: "indexOnly",
    });

    project.initialize(root);

    const oldKey = project.getTypeKey({ filePath: typesFile, typeName: "OldProps" });
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "OldProps" })?.schema
        ?.entries[0].name,
    ).toBe("OldProps");

    writeFileSync(typesFile, "export interface NewProps { label: string }\n");
    const refresh = project.refreshFile(typesFile);

    const newKey = project.getTypeKey({ filePath: typesFile, typeName: "NewProps" });

    expect(refresh.removedKeys).toEqual([oldKey]);
    expect(refresh.affectedKeys).toEqual([newKey, oldKey].sort());
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "OldProps" }),
    ).toBeUndefined();
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "NewProps" })?.schema
        ?.entries[0].name,
    ).toBe("NewProps");
  });

  it("atomically rebuilds schemas affected through source dependencies", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-refresh-deps-"));
    const baseFile = join(root, "base.ts");
    const buttonFile = join(root, "button.ts");
    writeFileSync(baseFile, "export interface BaseProps { base: string }\n");
    writeFileSync(
      buttonFile,
      "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { label: string }\n",
    );
    const project = new DocgenProject({
      config: resolveConfig(),
      buildMode: "indexOnly",
    });
    project.initialize(root);
    const buttonKey = project.getTypeKey({ filePath: buttonFile, typeName: "ButtonProps" });
    expect(
      project
        .getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" })
        ?.schema?.entries[0].properties.map((prop) => prop.name),
    ).toEqual(["base", "label"]);

    writeFileSync(baseFile, "export interface BaseProps { base: string; added: boolean }\n");
    const refresh = project.refreshFile(baseFile);

    expect(refresh.kind).toBe("source");
    expect(refresh.affectedKeys).toContain(buttonKey);
    expect(
      project
        .getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" })
        ?.schema?.entries[0].properties.map((prop) => prop.name),
    ).toEqual(["base", "added", "label"]);
  });

  it("rebuilds dependent schemas when a removed referenced type is restored", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-restore-dependency-"));
    const baseFile = join(root, "base.ts");
    const buttonFile = join(root, "button.ts");
    writeFileSync(baseFile, "export interface BaseProps { base: string }\n");
    writeFileSync(
      buttonFile,
      "import type { BaseProps } from './base'\nexport interface ButtonProps extends BaseProps { label: string }\n",
    );
    const project = new DocgenProject({
      config: resolveConfig(),
      buildMode: "indexOnly",
    });
    project.initialize(root);
    const buttonKey = project.getTypeKey({ filePath: buttonFile, typeName: "ButtonProps" });
    project.getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" });

    unlinkSync(baseFile);
    expect(project.refreshFile(baseFile).affectedKeys).toContain(buttonKey);

    writeFileSync(baseFile, "export interface BaseProps { restored: boolean }\n");
    const restored = project.refreshFile(baseFile);

    expect(restored.affectedKeys).toContain(buttonKey);
    expect(
      project
        .getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" })
        ?.schema?.entries[0].properties.map((property) => property.name),
    ).toEqual(["restored", "label"]);
  });

  it("refreshes related entries when an intermediate barrel changes or returns", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-related-barrel-refresh-"));
    const b1 = join(root, "b1.ts");
    const b2 = join(root, "b2.ts");
    const barrel = join(root, "barrel.ts");
    const a = join(root, "a.ts");
    const rootFile = join(root, "root.ts");
    const other = join(root, "other.ts");
    writeFileSync(b1, "export interface B { first: string }");
    writeFileSync(b2, "export interface B { second: number }");
    writeFileSync(barrel, "export type { B } from './b1'");
    writeFileSync(a, "import type { B } from './barrel'; export interface A { b: B }");
    writeFileSync(rootFile, "import type { A } from './a'; export interface Root { a: A }");
    writeFileSync(other, "export interface Other { stable: boolean }");
    const project = new DocgenProject({ config: resolveConfig(), buildMode: "indexOnly" });
    project.initialize(root);
    const rootKey = project.getTypeKey({ filePath: rootFile, typeName: "Root" });
    const first = project.getSchemaBuildResult({ sourceFile: rootFile, typeName: "Root" });
    const otherSchema = project.getSchema({ sourceFile: other, typeName: "Other" });
    expect(first?.dependencyRecords.map((record) => record.filePath)).toContain(
      barrel.replace(/\\/g, "/"),
    );
    writeFileSync(barrel, "export type { B } from './b2'");
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    expect(
      project
        .getSchema({ sourceFile: rootFile, typeName: "Root" })
        ?.related?.find((entry) => entry.name === "B")
        ?.properties.map((property) => property.name),
    ).toEqual(["second"]);
    expect(project.getSchema({ sourceFile: other, typeName: "Other" })).toBe(otherSchema);
    unlinkSync(barrel);
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    writeFileSync(barrel, "export type { B } from './b1'");
    expect(project.refreshFile(barrel).affectedKeys).toContain(rootKey);
    expect(
      project
        .getSchema({ sourceFile: rootFile, typeName: "Root" })
        ?.related?.find((entry) => entry.name === "B")
        ?.properties.map((property) => property.name),
    ).toEqual(["first"]);
    project.dispose();
  });

  it("recovers dependents when a declaration-free barrel file is restored", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-restore-barrel-"));
    const baseFile = join(root, "base.ts");
    const barrelFile = join(root, "index.ts");
    const buttonFile = join(root, "button.ts");
    writeFileSync(baseFile, "export interface BaseProps { base: string }\n");
    writeFileSync(barrelFile, "export type { BaseProps } from './base'\n");
    writeFileSync(
      buttonFile,
      "import type { BaseProps } from './index'\nexport interface ButtonProps extends BaseProps { label: string }\n",
    );
    const project = new DocgenProject({
      config: resolveConfig(),
      buildMode: "indexOnly",
    });
    project.initialize(root);
    const buttonKey = project.getTypeKey({ filePath: buttonFile, typeName: "ButtonProps" });
    project.getSchemaBuildResult({ sourceFile: buttonFile, typeName: "ButtonProps" });

    unlinkSync(barrelFile);
    expect(project.refreshFile(barrelFile).affectedKeys).toContain(buttonKey);

    writeFileSync(barrelFile, "export type { BaseProps } from './base'\n");
    expect(project.refreshFile(barrelFile).affectedKeys).toContain(buttonKey);
  });

  it("tracks custom and extended tsconfig files for atomic project refresh", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-refresh-config-"));
    const baseConfig = join(root, "base.json");
    const customConfig = join(root, "custom.tsconfig.json");
    const typesFile = join(root, "types.ts");
    writeFileSync(baseConfig, JSON.stringify({ compilerOptions: { strict: true } }));
    writeFileSync(customConfig, JSON.stringify({ extends: "./base.json", include: ["*.ts"] }));
    writeFileSync(typesFile, "export interface Props { label: string }\n");
    const project = new DocgenProject({
      config: resolveConfig({ tsconfig: customConfig }),
      buildMode: "indexOnly",
    });
    project.initialize(root);
    const initial = project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "Props" });
    const key = project.getTypeKey({ filePath: typesFile, typeName: "Props" });

    expect(initial?.dependencyRecords).toContainEqual({
      kind: "projectConfig",
      filePath: customConfig.replace(/\\/g, "/"),
    });
    expect(initial?.dependencyRecords).toContainEqual({
      kind: "projectConfig",
      filePath: baseConfig.replace(/\\/g, "/"),
    });
    const unrelatedConfig = join(root, "tsconfig.json");
    writeFileSync(unrelatedConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    expect(project.refreshFile(unrelatedConfig).kind).toBe("source");
    expect(project.getDiagnostics()).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: expect.stringMatching(/^source-/),
          filePath: unrelatedConfig.replace(/\\/g, "/"),
        }),
      ]),
    );

    writeFileSync(baseConfig, JSON.stringify({ compilerOptions: { strict: false } }));
    const refresh = project.refreshFile(baseConfig);

    expect(refresh.kind).toBe("config");
    expect(refresh.affectedKeys).toContain(key);
    expect(refresh.buildResults.some((result) => result.key === key)).toBe(true);
  });

  it("does not discard a built schema when another requested type is absent", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-project-missing-lookup-"));
    const typesFile = join(root, "types.ts");
    writeFileSync(typesFile, "export interface Props { label: string }\n");
    const project = new DocgenProject({
      config: resolveConfig(),
      buildMode: "indexOnly",
    });
    project.initialize(root);

    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "Props" })?.rebuilt,
    ).toBe(true);
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "MissingProps" }),
    ).toBeUndefined();
    expect(
      project.getSchemaBuildResult({ sourceFile: typesFile, typeName: "Props" })?.rebuilt,
    ).toBe(false);
  });

  it.each(["types.ts", "types.d.ts"])(
    "preserves an explicitly requested outside-scan target in %s across config refresh",
    (fileName) => {
      const root = mkdtempSync(join(tmpdir(), "oxc-docgen-outside-refresh-"));
      const extrasDir = join(root, "extras");
      const tsconfig = join(root, "tsconfig.json");
      const target = join(extrasDir, fileName);
      mkdirSync(join(root, "src"));
      mkdirSync(extrasDir);
      writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { strict: true } }));
      writeFileSync(target, "export interface OutsideProps { label: string }\n");
      const project = new DocgenProject({
        config: resolveConfig({ include: ["src/**/*.ts"], tsconfig }),
        buildMode: "indexOnly",
      });
      try {
        expect(project.initialize(root)).toEqual([]);
        const first = project.getSchemaBuildResult({
          sourceFile: target,
          typeName: "OutsideProps",
        });
        const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });
        expect(first?.schema?.entries[0].name).toBe("OutsideProps");

        writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { strict: false } }));
        const refresh = project.refreshFile(tsconfig);
        expect(refresh.kind).toBe("config");
        expect(refresh.affectedKeys).toContain(key);
        expect(refresh.removedKeys).not.toContain(key);
        expect(refresh.buildResults.filter((result) => result.key === key)).toHaveLength(1);
        const rebuilt = refresh.buildResults.find((result) => result.key === key);
        expect(rebuilt?.rebuilt).toBe(true);
        expect(rebuilt?.schema?.entries[0].properties.map((property) => property.name)).toEqual([
          "label",
        ]);
        const hit = project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" });
        expect(hit?.rebuilt).toBe(false);
        expect(hit?.schema).toBe(rebuilt?.schema);
      } finally {
        project.dispose();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("rebuilds outside-scan targets once in key order without building unrelated lazy types", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-outside-multiple-"));
    const extrasDir = join(root, "extras");
    const tsconfig = join(root, "tsconfig.json");
    const target = join(extrasDir, "types.ts");
    mkdirSync(join(root, "src"));
    mkdirSync(extrasDir);
    writeFileSync(tsconfig, "{}");
    writeFileSync(
      target,
      "export interface URLProps { first: string }\nexport interface UrlProps { second: number }\ninterface UnusedProps { unused: boolean }\n",
    );
    const project = new DocgenProject({
      config: resolveConfig({ include: ["src/**/*.ts"], tsconfig }),
      buildMode: "indexOnly",
    });
    try {
      project.initialize(root);
      for (const typeName of ["URLProps", "UrlProps"]) {
        expect(
          project.getSchemaBuildResult({ sourceFile: target, typeName })?.schema,
        ).toBeDefined();
      }
      const refresh = project.refreshFile(tsconfig);
      expect(refresh.buildResults.map((result) => result.key)).toEqual(
        ["URLProps", "UrlProps"]
          .map((typeName) => project.getTypeKey({ filePath: target, typeName }))
          .sort(),
      );
      expect(new Set(refresh.buildResults.map((result) => result.key)).size).toBe(2);
    } finally {
      project.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes an outside-scan target that was deleted before config refresh", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-outside-deleted-"));
    const extrasDir = join(root, "extras");
    const tsconfig = join(root, "tsconfig.json");
    const target = join(extrasDir, "types.ts");
    mkdirSync(join(root, "src"));
    mkdirSync(extrasDir);
    writeFileSync(tsconfig, "{}");
    writeFileSync(target, "export interface OutsideProps { label: string }\n");
    const project = new DocgenProject({
      config: resolveConfig({ include: ["src/**/*.ts"], tsconfig }),
      buildMode: "indexOnly",
    });
    try {
      project.initialize(root);
      project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" });
      const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });
      unlinkSync(target);
      const refresh = project.refreshFile(tsconfig);
      expect(refresh.removedKeys).toContain(key);
      expect(refresh.buildResults.some((result) => result.key === key)).toBe(false);
      expect(
        project.getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" }),
      ).toBeUndefined();
    } finally {
      project.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("restores current alias resolution and dependency tracking for an outside-scan target", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-outside-alias-"));
    const srcDir = join(root, "src");
    const extrasDir = join(root, "extras");
    const baseConfig = join(root, "base.json");
    const tsconfig = join(root, "tsconfig.json");
    const first = join(srcDir, "first.ts");
    const second = join(srcDir, "second.ts");
    const target = join(extrasDir, "types.ts");
    mkdirSync(srcDir);
    mkdirSync(extrasDir);
    writeFileSync(baseConfig, JSON.stringify({ compilerOptions: { baseUrl: "." } }));
    writeFileSync(
      tsconfig,
      JSON.stringify({
        extends: "./base.json",
        compilerOptions: { paths: { "@base": ["src/first.ts"] } },
      }),
    );
    writeFileSync(first, "export interface BaseProps { first: string }\n");
    writeFileSync(second, "export interface BaseProps { second: number }\n");
    writeFileSync(
      target,
      "import type { BaseProps } from '@base'\nexport interface OutsideProps extends BaseProps { label: string }\n",
    );
    const project = new DocgenProject({
      config: resolveConfig({ include: ["src/**/*.ts"], tsconfig }),
      buildMode: "indexOnly",
    });
    try {
      project.initialize(root);
      const key = project.getTypeKey({ filePath: target, typeName: "OutsideProps" });
      const properties = () =>
        project
          .getSchemaBuildResult({ sourceFile: target, typeName: "OutsideProps" })
          ?.schema?.entries[0].properties.map((property) => property.name);
      expect(properties()).toEqual(["first", "label"]);

      writeFileSync(
        tsconfig,
        JSON.stringify({
          extends: "./base.json",
          compilerOptions: { paths: { "@base": ["src/second.ts"] } },
        }),
      );
      const configRefresh = project.refreshFile(tsconfig);
      expect(configRefresh.kind).toBe("config");
      expect(configRefresh.removedKeys).not.toContain(key);
      expect(
        configRefresh.buildResults
          .find((result) => result.key === key)
          ?.schema?.entries[0].properties.map((property) => property.name),
      ).toEqual(["second", "label"]);
      expect(properties()).toEqual(["second", "label"]);

      writeFileSync(second, "export interface BaseProps { second: number; added: boolean }\n");
      const sourceRefresh = project.refreshFile(second);
      expect(sourceRefresh.affectedKeys).toContain(key);
      expect(properties()).toEqual(["second", "added", "label"]);

      writeFileSync(
        baseConfig,
        JSON.stringify({ compilerOptions: { baseUrl: ".", strict: false } }),
      );
      expect(project.refreshFile(baseConfig).kind).toBe("config");
      expect(properties()).toEqual(["second", "added", "label"]);
    } finally {
      project.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["eagerPublic", "eagerAll"] as const)(
    "keeps %s startup policy when restoring an outside-scan source",
    (buildMode) => {
      const root = mkdtempSync(join(tmpdir(), "oxc-docgen-outside-eager-"));
      const srcDir = join(root, "src");
      const extrasDir = join(root, "extras");
      const tsconfig = join(root, "tsconfig.json");
      const target = join(extrasDir, "types.ts");
      mkdirSync(srcDir);
      mkdirSync(extrasDir);
      writeFileSync(tsconfig, "{}");
      writeFileSync(
        target,
        "export interface PublicProps { label: string }\ninterface LocalProps { hidden: boolean }\n",
      );
      const project = new DocgenProject({
        config: resolveConfig({ include: ["src/**/*.ts"], tsconfig }),
        buildMode,
      });
      try {
        project.initialize(root);
        project.getSchemaBuildResult({ sourceFile: target, typeName: "PublicProps" });
        const refresh = project.refreshFile(tsconfig);
        const keys = refresh.buildResults.map((result) => result.key);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys).toContain(project.getTypeKey({ filePath: target, typeName: "PublicProps" }));
        expect(
          keys.includes(project.getTypeKey({ filePath: target, typeName: "LocalProps" })),
        ).toBe(buildMode === "eagerAll");
      } finally {
        project.dispose();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

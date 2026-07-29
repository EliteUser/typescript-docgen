import { mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DocgenProject, resolveConfig } from "../../src/index";
import { ProjectSchemaCache } from "../../src/project/project-schema-cache";
import { ProjectTypeIndex } from "../../src/project/project-type-index";
import { TypeResolver } from "../../src/resolver/resolver";

describe("ProjectSchemaCache", () => {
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

    expect(cache.registerAll(entries)).toEqual([]);
    expect(cache.getBuiltEntryCount()).toBe(0);

    const key = index.getTypeKey({ filePath: typesFile, typeName: "ButtonProps" });
    const firstResult = cache.ensureSchema(key);

    expect(firstResult?.schema?.entries[0].name).toBe("ButtonProps");
    expect(firstResult?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
    expect(firstResult?.resolution?.fallbackReason).toBe("staticResolved");
    expect(firstResult?.dependencyRecords.map((record) => record.kind)).toEqual(
      expect.arrayContaining(["schemaOwner", "entrySource", "relatedEntrySource"]),
    );
    expect(firstResult?.rebuilt).toBe(true);
    expect(cache.getBuiltEntryCount()).toBe(1);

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
    const buildResults = cache.registerAll(index.initialize(root));

    expect(buildResults.map((result) => result.entry?.name)).toEqual(["TokenName", "PublicProps"]);
    expect(buildResults[1]?.schema?.related?.map((entry) => entry.name)).toEqual(["TokenName"]);
    expect(cache.getBuiltEntryCount()).toBe(2);

    const internalKey = index.getTypeKey({ filePath: typesFile, typeName: "InternalProps" });

    expect(cache.ensureEntry(internalKey)?.entry?.name).toBe("InternalProps");
    expect(cache.getBuiltEntryCount()).toBe(3);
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

    cache.registerAll(index.initialize(root));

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

    cache.registerAll(index.initialize(root));

    const key = index.getTypeKey({ filePath: typesFile, typeName: "ButtonProps" });
    expect(cache.ensureSchema(key)?.schema?.entries[0].name).toBe("ButtonProps");

    unlinkSync(typesFile);
    resolver.invalidateFile(typesFile);

    const result = cache.rebuildEntry(key);

    expect(result?.rebuilt).toBe(true);
    expect(result?.schema).toBeUndefined();
    expect(cache.get(key)?.schema).toBeUndefined();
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
});

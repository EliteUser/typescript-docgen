import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { TypeRegistry } from "../../src/registry/type-registry";

describe("TypeRegistry consumer ownership", () => {
  it("returns type consumers affected by a source refresh", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-registry-type-"));
    const typesFile = join(root, "types.ts");
    const consumerFile = join(root, "consumer.ts");
    writeFileSync(typesFile, "export interface Props { label: string }\n");

    const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
    registry.initialize(root);
    registry.getSchema("Props", typesFile);
    registry.registerConsumer({
      consumerModule: consumerFile,
      typeName: "Props",
      sourceFile: typesFile,
    });

    writeFileSync(typesFile, "export interface Props { label: string; count: number }\n");

    expect(registry.invalidateFile(typesFile)).toEqual([normalize(consumerFile)]);
    expect(
      registry
        .getSchema("Props", typesFile)
        ?.entries[0].properties.map((property) => property.name),
    ).toEqual(["label", "count"]);

    registry.dispose();
  });

  it("returns consumers registered against recoverable file dependencies", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-registry-file-"));
    const typesFile = join(root, "types.ts");
    const missingFile = join(root, "missing.ts");
    const consumerFile = join(root, "consumer.ts");
    writeFileSync(typesFile, "export interface Props { label: string }\n");

    const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
    registry.initialize(root);
    registry.registerFileDependency(consumerFile, missingFile);

    expect(registry.invalidateFile(missingFile)).toEqual([normalize(consumerFile)]);

    registry.dispose();
  });

  it("clears both type and file ownership for a transformed consumer", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-registry-clear-"));
    const typesFile = join(root, "types.ts");
    const dependencyFile = join(root, "dependency.ts");
    const consumerFile = join(root, "consumer.ts");
    writeFileSync(typesFile, "export interface Props { label: string }\n");
    writeFileSync(dependencyFile, "export type Dependency = string\n");

    const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
    registry.initialize(root);
    registry.registerConsumer({
      consumerModule: consumerFile,
      typeName: "Props",
      sourceFile: typesFile,
    });
    registry.registerFileDependency(consumerFile, dependencyFile);
    registry.clearConsumer(consumerFile);

    expect(registry.invalidateFile(typesFile)).toEqual([]);
    expect(registry.invalidateFile(dependencyFile)).toEqual([]);

    registry.dispose();
  });

  it("invalidates every registered consumer when project configuration changes", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-registry-config-"));
    const tsconfig = join(root, "tsconfig.json");
    const typesFile = join(root, "types.ts");
    const firstConsumer = join(root, "first.ts");
    const secondConsumer = join(root, "second.ts");
    writeFileSync(tsconfig, JSON.stringify({ include: ["*.ts"] }));
    writeFileSync(typesFile, "export interface Props { label: string }\n");

    const registry = new TypeRegistry(resolveConfig({ tsconfig }), { buildMode: "indexOnly" });
    registry.initialize(root);
    registry.registerConsumerModule(firstConsumer);
    registry.registerConsumerModule(secondConsumer);
    writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
    );

    expect(new Set(registry.invalidateFile(tsconfig))).toEqual(
      new Set([normalize(firstConsumer), normalize(secondConsumer)]),
    );

    registry.dispose();
  });
});

const normalize = (path: string): string => path.replace(/\\/g, "/");

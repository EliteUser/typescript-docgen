import type { DocgenConfig } from "@synthfall/oxc-ts-docgen";

import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { normalize, writeProject } from "../../../docgen/tests/support/project";
import { TypeRegistry } from "../../src/registry/type-registry";

const registries: TypeRegistry[] = [];

afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
});

const createRegistry = (root: string, config: Partial<DocgenConfig> = {}): TypeRegistry => {
  const registry = new TypeRegistry(resolveConfig(config), { buildMode: "indexOnly" });
  registries.push(registry);
  registry.initialize(root);
  return registry;
};

const PROPS_SOURCE = "export interface Props { label: string }\n";

describe("TypeRegistry consumer ownership", () => {
  it("returns type consumers affected by a source refresh", () => {
    const root = writeProject({ "types.ts": PROPS_SOURCE });
    const typesFile = join(root, "types.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry(root);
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
  });

  it("returns consumers registered against recoverable file dependencies", () => {
    const root = writeProject({ "types.ts": PROPS_SOURCE });
    const missingFile = join(root, "missing.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry(root);
    registry.registerFileDependency(consumerFile, missingFile);

    expect(registry.invalidateFile(missingFile)).toEqual([normalize(consumerFile)]);
  });

  it("clears both type and file ownership for a transformed consumer", () => {
    const root = writeProject({
      "types.ts": PROPS_SOURCE,
      "dependency.ts": "export type Dependency = string\n",
    });
    const typesFile = join(root, "types.ts");
    const dependencyFile = join(root, "dependency.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry(root);
    registry.registerConsumer({
      consumerModule: consumerFile,
      typeName: "Props",
      sourceFile: typesFile,
    });
    registry.registerFileDependency(consumerFile, dependencyFile);
    registry.clearConsumer(consumerFile);

    expect(registry.invalidateFile(typesFile)).toEqual([]);
    expect(registry.invalidateFile(dependencyFile)).toEqual([]);
  });

  it("invalidates every registered consumer when project configuration changes", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
      "types.ts": PROPS_SOURCE,
    });
    const tsconfig = join(root, "tsconfig.json");
    const firstConsumer = join(root, "first.ts");
    const secondConsumer = join(root, "second.ts");

    const registry = createRegistry(root, { tsconfig });
    registry.registerConsumerModule(firstConsumer);
    registry.registerConsumerModule(secondConsumer);
    writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
    );

    expect(new Set(registry.invalidateFile(tsconfig))).toEqual(
      new Set([normalize(firstConsumer), normalize(secondConsumer)]),
    );
  });
});

import type { DocgenConfig } from "@synthfall/typescript-docgen";

import { resolveConfig } from "@synthfall/typescript-docgen";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { normalize, writeProject } from "../../../docgen/tests/support/project.test-utils";
import { TypeRegistry } from "../../src/registry";

const registries: TypeRegistry[] = [];

afterEach(() => {
  for (const registry of registries.splice(0)) {
    registry.dispose();
  }
});

const createRegistry = (config: Partial<DocgenConfig> = {}): TypeRegistry => {
  const registry = new TypeRegistry(resolveConfig(config));
  registries.push(registry);

  return registry;
};

const PROPS_SOURCE = "export interface Props { label: string }\n";

describe("[Registry] TypeRegistry consumer ownership", () => {
  it("Returns type consumers affected by a source refresh", () => {
    const root = writeProject({ "types.ts": PROPS_SOURCE });
    const typesFile = join(root, "types.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry();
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

  it("Returns consumers registered against recoverable file dependencies", () => {
    const root = writeProject({ "types.ts": PROPS_SOURCE });
    const missingFile = join(root, "missing.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry();
    registry.registerFileDependency(consumerFile, missingFile);

    expect(registry.invalidateFile(missingFile)).toEqual([normalize(consumerFile)]);
  });

  it("Clears both type and file ownership for a transformed consumer", () => {
    const root = writeProject({
      "types.ts": PROPS_SOURCE,
      "dependency.ts": "export type Dependency = string\n",
    });
    const typesFile = join(root, "types.ts");
    const dependencyFile = join(root, "dependency.ts");
    const consumerFile = join(root, "consumer.ts");

    const registry = createRegistry();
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

  it("Invalidates every registered consumer when project configuration changes", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
      "types.ts": PROPS_SOURCE,
    });
    const tsconfig = join(root, "tsconfig.json");
    const firstConsumer = join(root, "first.ts");
    const secondConsumer = join(root, "second.ts");

    const registry = createRegistry({ tsconfig });
    registry.registerConsumerModule(firstConsumer);
    registry.registerConsumerModule(secondConsumer);
    writeFileSync(
      tsconfig,
      JSON.stringify({
        compilerOptions: { strict: true },
        include: ["*.ts"],
      }),
    );

    expect(new Set(registry.invalidateFile(tsconfig))).toEqual(
      new Set([normalize(firstConsumer), normalize(secondConsumer)]),
    );
  });
});

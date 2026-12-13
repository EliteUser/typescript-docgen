import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { normalize, writeProject } from "../../../docgen/tests/support/project.test-utils";
import { createRegistry } from "../support/registry.test-utils";

const PROPS_SOURCE = "export interface Props { label: string }\n";

describe("[Registry] TypeRegistry consumer ownership", () => {
  it("Keeps absolute paths in the cached schema and dependencies", () => {
    const root = writeProject({ "types.ts": PROPS_SOURCE });
    const file = join(root, "types.ts");
    const registry = createRegistry({}, root);
    const result = registry.getSchemaBuildResult("Props", file)!;
    const client = registry.toClientSchema(result.schema!);
    const cached = registry.getSchemaBuildResult("Props", file)?.schema;

    expect(client.entries[0].source.filePath).toBe("types.ts");
    expect(cached?.entries[0].source.filePath).toBe(normalize(file));
    expect(result.dependencies).toContain(normalize(file));
  });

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

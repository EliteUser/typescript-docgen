import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { rmSync } from "node:fs";
import { afterAll, describe, test } from "vitest";

import { TypeRegistry } from "../../src/registry/type-registry";
import { transformGetDocs } from "../../src/transform/transform";
import { createTransformProjectFixture } from "../support/transform-project-fixture";

const fixture = createTransformProjectFixture("oxc-docgen-vite-bench-");
const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
registry.initialize(fixture.root);
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, { force: true, recursive: true });
});

describe("Vite adapter benchmarks", () => {
  test("warm inline transform", async ({ bench }) => {
    await bench("warm inline transform", () => {
      transformGetDocs({
        code: fixture.consumerCode,
        id: fixture.consumerFile,
        options: { compiler: registry },
      });
    }).run();
  });

  test("registry source invalidation", async ({ bench }) => {
    await bench("registry source invalidation", () => {
      registry.invalidateFile(fixture.leafFile);
    }).run();
  });
});

import { resolveConfig } from "@synthfall/typescript-docgen";
import { rmSync } from "node:fs";
import { afterAll, describe, test } from "vitest";

import { TypeRegistry } from "../../src/registry";
import { transformGetDocs } from "../../src/transform";
import { createTransformProjectFixture } from "../support/transform-project-fixture.test-utils";

const fixture = createTransformProjectFixture();
const registry = new TypeRegistry(resolveConfig());
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, {
    force: true,
    recursive: true,
  });
});

describe("[Benchmark] Vite adapter", () => {
  test("Warm inline transform", async ({ bench }) => {
    await bench("Warm inline transform", () => {
      transformGetDocs({
        code: fixture.consumerCode,
        id: fixture.consumerFile,
        options: { compiler: registry },
      });
    }).run();
  });

  test("Registry source invalidation", async ({ bench }) => {
    await bench("Registry source invalidation", () => {
      registry.invalidateFile(fixture.leafFile);
    }).run();
  });
});

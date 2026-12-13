import { afterAll, describe, test } from "vitest";

import { transformGetDocs } from "../../src/transform";
import { createWarmTransformProject } from "../support/transform-project-fixture.test-utils";

const { fixture, registry, dispose } = createWarmTransformProject();

afterAll(dispose);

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

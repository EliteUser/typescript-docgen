import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { rmSync } from "node:fs";
import { afterAll, describe, it } from "vitest";

import { assertMedianUnder } from "../../../docgen/tests/support/perf";
import { TypeRegistry } from "../../src/registry/type-registry";
import { transformGetDocs } from "../../src/transform/transform";
import { createTransformProjectFixture } from "../support/transform-project-fixture";

const fixture = createTransformProjectFixture();
const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
registry.initialize(fixture.root);
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, { force: true, recursive: true });
});

describe("Vite transform performance budget", () => {
  it("keeps a warm inline transform under 50 ms", () => {
    assertMedianUnder("warm Vite transform", 50, 5, 21, () => {
      const result = transformGetDocs({
        code: fixture.consumerCode,
        id: fixture.consumerFile,
        options: { compiler: registry },
      });
      if (!result) {
        throw new Error("Performance transform did not produce output.");
      }
    });
  });
});

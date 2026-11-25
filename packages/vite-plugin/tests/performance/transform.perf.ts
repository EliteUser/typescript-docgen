import { resolveConfig } from "@synthfall/typescript-docgen";
import { rmSync } from "node:fs";
import { afterAll, describe, it } from "vitest";

import { assertMedianUnder } from "../../../docgen/tests/support/perf.test-utils";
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

describe("[Performance] Vite transform budget", () => {
  it("Keeps a warm inline transform under 50 ms", () => {
    assertMedianUnder({
      label: "warm Vite transform",
      budgetMs: 50,
      warmups: 5,
      samples: 21,
      operation: () => {
        const result = transformGetDocs({
          code: fixture.consumerCode,
          id: fixture.consumerFile,
          options: { compiler: registry },
        });

        if (!result) {
          throw new Error("Performance transform did not produce output.");
        }
      },
    });
  });
});

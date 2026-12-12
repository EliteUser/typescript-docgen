import { afterAll, describe, it } from "vitest";

import { assertMedianUnder } from "../../../docgen/tests/support/perf.test-utils";
import { transformGetDocs } from "../../src/transform";
import { createWarmTransformProject } from "../support/transform-project-fixture.test-utils";

const { fixture, registry, dispose } = createWarmTransformProject();

afterAll(dispose);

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

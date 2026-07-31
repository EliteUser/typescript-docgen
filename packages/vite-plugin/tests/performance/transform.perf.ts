import { resolveConfig } from "@synthfall/oxc-ts-docgen";
import { rmSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { afterAll, describe, expect, it } from "vitest";

import { TypeRegistry } from "../../src/registry/type-registry";
import { transformGetDocs } from "../../src/transform/transform";
import { createTransformProjectFixture } from "../support/transform-project-fixture";

const fixture = createTransformProjectFixture("oxc-docgen-vite-perf-");
const registry = new TypeRegistry(resolveConfig(), { buildMode: "indexOnly" });
registry.initialize(fixture.root);
registry.getSchema("TargetProps", fixture.targetFile);

afterAll(() => {
  registry.dispose();
  rmSync(fixture.root, { force: true, recursive: true });
});

describe("Vite transform performance budget", () => {
  it("keeps a warm inline transform under 50 ms", () => {
    for (let index = 0; index < 5; index++) {
      runTransform();
    }
    const durations = Array.from({ length: 21 }, () => {
      const startedAt = performance.now();
      runTransform();
      return performance.now() - startedAt;
    }).sort((left, right) => left - right);
    const median = durations[Math.floor(durations.length / 2)] ?? Number.POSITIVE_INFINITY;
    console.info(`[perf] warm Vite transform: median=${median.toFixed(3)}ms budget=50ms`);
    expect(median).toBeLessThanOrEqual(50);
  });
});

const runTransform = (): void => {
  const result = transformGetDocs({
    code: fixture.consumerCode,
    id: fixture.consumerFile,
    options: { compiler: registry },
  });
  if (!result) {
    throw new Error("Performance transform did not produce output.");
  }
};

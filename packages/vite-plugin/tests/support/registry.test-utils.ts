import type { DocgenConfig } from "@synthfall/typescript-docgen";

import { resolveConfig } from "@synthfall/typescript-docgen";
import { afterEach } from "vitest";

import { TypeRegistry } from "../../src/registry";

const registries: TypeRegistry[] = [];

afterEach(() => {
  for (const registry of registries.splice(0)) {
    registry.dispose();
  }
});

/**
 * A registry disposed after the current test.
 */
export const createRegistry = (config: Partial<DocgenConfig> = {}): TypeRegistry => {
  const registry = new TypeRegistry(resolveConfig(config));
  registries.push(registry);

  return registry;
};

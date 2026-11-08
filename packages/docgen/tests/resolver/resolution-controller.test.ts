import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/public/config";
import { parseSource } from "../../src/resolver/parser";
import { resolveDocEntry } from "../../src/resolver/resolution-controller";
import { TypeResolver } from "../../src/resolver/resolver";
import { writeProject } from "../support/project";

const fallbackSource = `
  type ElementType = 'a' | 'button'
  interface AnchorProps { href: string }
  interface ButtonNativeProps { disabled?: boolean }
  type ComponentPropsWithoutRef<T extends ElementType> = T extends 'a'
    ? AnchorProps
    : ButtonNativeProps
  type LinkProps = { label: string } & ComponentPropsWithoutRef<'a'>
`;

describe("resolveDocEntry", () => {
  it("keeps the partial static entry when semantic source disappears", () => {
    const filePath = join(writeProject({ "types.ts": fallbackSource }), "types.ts");
    const resolver = new TypeResolver(resolveConfig());
    try {
      const parsed = parseSource(fallbackSource, filePath);
      unlinkSync(filePath);
      const result = resolveDocEntry({
        config: resolver.config,
        resolver,
        request: { parsed, typeName: "LinkProps", filePath },
      });
      expect(result.fallbackReason).toBe("semanticFallbackUnavailable");
      expect(result.entry?.properties.map((prop) => prop.name)).toContain("label");
    } finally {
      resolver.dispose();
    }
  });
});

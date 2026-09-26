import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/public/config";
import { parseSource } from "../../src/resolver/parser";
import { resolveDocEntry } from "../../src/resolver/resolution-controller";
import { TypeResolver } from "../../src/resolver/resolver";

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
  it.each([
    {
      name: "resolved static entry",
      source: "interface ButtonProps { label: string }",
      typeName: "ButtonProps",
      expected: ["staticResolved", ["label"]],
    },
    {
      name: "missing target",
      source: "interface ButtonProps { label: string }",
      typeName: "MissingProps",
      expected: ["staticOpaque", undefined],
    },
  ])("returns the expected result for $name", ({ source, typeName, expected }) => {
    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    try {
      const result = resolveDocEntry({
        config,
        resolver,
        request: { parsed: parseSource(source, "case.ts"), typeName, filePath: "case.ts" },
      });
      expect([result.fallbackReason, result.entry?.properties.map((prop) => prop.name)]).toEqual(
        expected,
      );
    } finally {
      resolver.dispose();
    }
  });

  it("uses real semantic fallback for a conditional helper", () => {
    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    try {
      const result = resolveDocEntry({
        config,
        resolver,
        request: {
          parsed: parseSource(fallbackSource, "semantic.ts"),
          typeName: "LinkProps",
          filePath: "semantic.ts",
          sourceText: fallbackSource,
        },
      });
      expect(result.fallbackReason).toBe("semanticFallbackSucceeded");
      expect(result.entry?.properties.map((prop) => prop.name)).toEqual(["label", "href"]);
    } finally {
      resolver.dispose();
    }
  });

  it("supports a real semantic fallback for an empty object alias", () => {
    const source =
      "declare function createEmptyProps(): {}\ntype EmptyProps = ReturnType<typeof createEmptyProps>";
    const config = resolveConfig();
    const resolver = new TypeResolver(config);

    try {
      const result = resolveDocEntry({
        config,
        resolver,
        request: {
          parsed: parseSource(source, "semantic-empty.ts"),
          typeName: "EmptyProps",
          filePath: "semantic-empty.ts",
          sourceText: source,
        },
      });
      expect(result.fallbackReason).toBe("semanticFallbackSucceeded");
      expect(result.entry?.type).toEqual({ kind: "object", properties: [] });
    } finally {
      resolver.dispose();
    }
  });

  it("does not invoke semantic fallback in static mode", () => {
    const source =
      "interface BaseProps { label: string }\ntype PublicProps = InstanceType<BaseProps>";
    const config = resolveConfig({ analysis: "static" });
    const resolver = new TypeResolver(config);
    try {
      const result = resolveDocEntry({
        config,
        resolver,
        request: {
          parsed: parseSource(source, "static.ts"),
          typeName: "PublicProps",
          filePath: "static.ts",
        },
      });
      expect(result.fallbackReason).toBe("staticAnalysis");
      expect(result.entry?.properties.map((prop) => prop.name)).toEqual(["__unresolved"]);
    } finally {
      resolver.dispose();
    }
  });

  it("keeps the partial static entry when semantic source disappears", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-semantic-unavailable-"));
    const filePath = join(root, "types.ts");
    writeFileSync(filePath, fallbackSource);
    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    try {
      const parsed = parseSource(fallbackSource, filePath);
      unlinkSync(filePath);
      const result = resolveDocEntry({
        config,
        resolver,
        request: { parsed, typeName: "LinkProps", filePath },
      });
      expect(result.fallbackReason).toBe("semanticFallbackUnavailable");
      expect(result.entry?.properties.map((prop) => prop.name)).toContain("label");
    } finally {
      resolver.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

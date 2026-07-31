import { describe, expect, it } from "vitest";

import type { SemanticFallbackResolver } from "../../src/resolver/resolution-controller";

import { resolveConfig } from "../../src/public/config";
import { parseSource } from "../../src/resolver/parser";
import { resolveDocEntry } from "../../src/resolver/resolution-controller";
import { TypeResolver } from "../../src/resolver/resolver";
import { createTypeScriptSemanticFallbackResolver } from "../../src/semantic/semantic-property-resolver";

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
      expected: ["resolved", "staticResolved", ["label"]],
    },
    {
      name: "missing target",
      source: "interface ButtonProps { label: string }",
      typeName: "MissingProps",
      expected: ["opaque", "staticOpaque", undefined],
    },
    {
      name: "semantic boundary without a fallback",
      source: fallbackSource,
      typeName: "LinkProps",
      expected: ["semanticFallbackRequired", "semanticFallbackUnavailable", ["label"]],
    },
  ])("returns the expected result for $name", ({ source, typeName, expected }) => {
    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    const result = resolveDocEntry({
      config,
      resolver,
      request: { parsed: parseSource(source, "case.ts"), typeName, filePath: "case.ts" },
    });

    expect([
      result.status,
      result.fallbackReason,
      result.entry?.properties.map((prop) => prop.name),
    ]).toEqual(expected);
  });

  it("uses semantic fallback only when hybrid static extraction requires it", () => {
    const config = resolveConfig();
    const resolver = new TypeResolver(config);
    let calls = 0;
    const semanticFallback: SemanticFallbackResolver = (request) => {
      calls++;
      return request.staticEntry;
    };

    const result = resolveDocEntry({
      config,
      resolver,
      semanticFallback,
      request: {
        parsed: parseSource(fallbackSource, "semantic.ts"),
        typeName: "LinkProps",
        filePath: "semantic.ts",
      },
    });

    expect(result.fallbackReason).toBe("semanticFallbackSucceeded");
    expect(calls).toBe(1);
  });

  it("supports a real semantic fallback for an empty object alias", () => {
    const source =
      "declare function createEmptyProps(): {}\ntype EmptyProps = ReturnType<typeof createEmptyProps>";
    const config = resolveConfig();
    const resolver = new TypeResolver(config);

    const result = resolveDocEntry({
      config,
      resolver,
      semanticFallback: createTypeScriptSemanticFallbackResolver(config, resolver),
      request: {
        parsed: parseSource(source, "semantic-empty.ts"),
        typeName: "EmptyProps",
        filePath: "semantic-empty.ts",
        sourceText: source,
      },
    });

    expect(result.fallbackReason).toBe("semanticFallbackSucceeded");
    expect(result.entry?.type).toEqual({ kind: "object", properties: [] });
  });

  it("does not invoke semantic fallback in static mode", () => {
    const source =
      "interface BaseProps { label: string }\ntype PublicProps = InstanceType<BaseProps>";
    const config = resolveConfig({ analysis: "static" });
    const resolver = new TypeResolver(config);
    let calls = 0;

    const result = resolveDocEntry({
      config,
      resolver,
      semanticFallback: (request) => {
        calls++;
        return request.staticEntry;
      },
      request: {
        parsed: parseSource(source, "static.ts"),
        typeName: "PublicProps",
        filePath: "static.ts",
      },
    });

    expect(result.fallbackReason).toBe("staticAnalysis");
    expect(calls).toBe(0);
  });
});

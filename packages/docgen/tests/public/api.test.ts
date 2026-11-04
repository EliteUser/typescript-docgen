import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocEntry } from "../../src/index";

import {
  generateDocs,
  generateDocsFromSource,
  generateDocsResultFromSource,
  resolveConfig,
} from "../../src/index";
import { generateDocsWithResolver } from "../../src/public/api";
import { TypeResolver } from "../../src/resolver/resolver";

describe("documentation generation API", () => {
  it.each([
    [
      "indexed access",
      'type Registry = { button: { label: string } }; export type Props = Registry["button"]',
      "label",
    ],
    [
      "conditional",
      "export type Props = true extends true ? { label: string } : { disabled: boolean }",
      "label",
    ],
  ])("extracts properties from a direct %s alias", (_name, source, propertyName) => {
    const result = generateDocsResultFromSource({ source, typeName: "Props" });
    expect(result.schema.entries[0].properties.map((property) => property.name)).toEqual([
      propertyName,
    ]);
  });

  it("keeps a scalar indexed-access alias as a scalar schema", () => {
    const result = generateDocsResultFromSource({
      source: 'type Registry = { count: number }; export type Count = Registry["count"]',
      typeName: "Count",
    });
    expect(result.schema.entries[0].properties).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });
  it("keeps source and file generation aligned and JSON-compatible", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-api-parity-"));
    const filePath = join(root, "button.ts");
    const source = [
      "export type ButtonSize = 'small' | 'large'",
      "/** Public button props. */",
      "export interface ButtonProps {",
      "  /** Visible label. */",
      "  label: string",
      "  /** Button size. */",
      "  size?: ButtonSize",
      "  /** Click handler. */",
      "  onClick(value: number): boolean",
      "}",
    ].join("\n");
    writeFileSync(filePath, source);

    const fromSource = generateDocsFromSource({
      source,
      typeName: "ButtonProps",
      fileName: filePath,
    });
    const fromFile = generateDocs({ filePath, typeName: "ButtonProps" });

    expect(comparableEntry(fromSource.entries[0])).toEqual(comparableEntry(fromFile.entries[0]));
    expect(fromSource.related?.map((entry) => entry.name)).toEqual(["ButtonSize"]);
    expect(JSON.parse(JSON.stringify(fromSource))).toEqual(fromSource);
  });

  it.each([
    {
      name: "interface",
      source: "export interface Props { label: string }",
      typeName: "Props",
      kind: "interface",
      propertyNames: ["label"],
    },
    {
      name: "object type alias",
      source: "export type Options = { count?: number }",
      typeName: "Options",
      kind: "typeAlias",
      propertyNames: ["count"],
    },
    {
      name: "enum",
      source: "export enum Status { Ready = 'ready', Pending = 2 }",
      typeName: "Status",
      kind: "enum",
      propertyNames: ["Ready", "Pending"],
    },
  ])("supports the representative $name declaration", (testCase) => {
    const schema = generateDocsFromSource({
      source: testCase.source,
      typeName: testCase.typeName,
      fileName: `${testCase.typeName}.ts`,
    });

    expect(schema.entries[0]).toMatchObject({
      name: testCase.typeName,
      kind: testCase.kind,
    });
    expect(schema.entries[0].properties.map((property) => property.name)).toEqual(
      testCase.propertyNames,
    );
  });

  it("preserves enum auto values, numeric expressions, and unresolved initializers", () => {
    const schema = generateDocsFromSource({
      source:
        "export enum Sequence { Auto, Negative = -2, Next, Shift = 1 << 2, Unknown = external, AfterUnknown }",
      typeName: "Sequence",
      fileName: "sequence.ts",
    });

    expect(schema.entries[0].properties.map((property) => [property.name, property.type])).toEqual([
      ["Auto", { kind: "literal", value: "0" }],
      ["Negative", { kind: "literal", value: "-2" }],
      ["Next", { kind: "literal", value: "-1" }],
      ["Shift", { kind: "literal", value: "4" }],
      ["Unknown", { kind: "unresolved", text: "external" }],
      ["AfterUnknown", { kind: "literal", value: "AfterUnknown" }],
    ]);
  });

  it("represents unions and function properties structurally", () => {
    const schema = generateDocsFromSource({
      source: [
        "export interface Props {",
        "  variant: 'primary' | 'secondary'",
        "  onChange?: (value: string) => void",
        "}",
      ].join("\n"),
      typeName: "Props",
      fileName: "structured-types.ts",
    });
    const properties = Object.fromEntries(
      schema.entries[0].properties.map((property) => [property.name, property]),
    );

    expect(properties.variant.type).toMatchObject({
      kind: "union",
      members: [
        { kind: "literal", value: "'primary'" },
        { kind: "literal", value: "'secondary'" },
      ],
    });
    expect(properties.onChange).toMatchObject({
      optional: true,
      type: {
        kind: "function",
        parameters: [{ name: "value", optional: false, rest: false }],
        returnType: { kind: "intrinsic", name: "void" },
      },
    });
  });

  it("applies property filtering recursively while retaining tag-only documentation", () => {
    const schema = generateDocsFromSource({
      source: [
        "export interface Props {",
        "  /** Visible. */",
        "  visible: string",
        "  undocumented: string",
        "  /** @deprecated */",
        "  legacy: boolean",
        "  /** Nested options. */",
        "  nested: {",
        "    /** Retained nested value. */",
        "    retained: number",
        "    hidden: number",
        "  }",
        "}",
      ].join("\n"),
      typeName: "Props",
      fileName: "filtering.ts",
      config: { skipPropsWithoutDoc: true },
    });
    const entry = schema.entries[0];
    const nested = entry.properties.find((property) => property.name === "nested");

    expect(entry.properties.map((property) => property.name)).toEqual([
      "visible",
      "legacy",
      "nested",
    ]);
    expect(entry.properties.find((property) => property.name === "legacy")?.tags).toHaveProperty(
      "deprecated",
    );
    expect(nested?.type).toMatchObject({
      kind: "object",
      properties: [expect.objectContaining({ name: "retained" })],
    });
  });

  it("uses semantic fallback for unsupported object-like aliases", () => {
    const source = [
      "interface NativeProps { href: string; target?: string }",
      "declare function getNativeProps(): NativeProps",
      "export type LinkProps = ReturnType<typeof getNativeProps> & { label: string }",
    ].join("\n");
    const schema = generateDocsFromSource({
      source,
      typeName: "LinkProps",
      fileName: "semantic-fallback.ts",
    });

    expect(schema.entries[0].properties.map((property) => property.name).sort()).toEqual([
      "href",
      "label",
      "target",
    ]);
    expect(schema.entries[0].properties).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "__unresolved" })]),
    );
  });

  it.each(["Native", "Props"])("preserves JSDoc normalization and parsers for %s", (typeName) => {
    const schema = generateDocsFromSource({
      source: [
        "interface Native {",
        "  /** Value documentation.",
        "   * @example first",
        "   * @example",
        "   * @example third",
        "   * @default initial",
        "   * @defaultValue final",
        "   * @weight 2",
        "   */",
        "  value: string",
        "}",
        "declare function getNative(): Native",
        "export type Props = ReturnType<typeof getNative>",
      ].join("\n"),
      typeName,
      fileName: "jsdoc-parity.ts",
      config: { tags: { weight: Number } },
    });

    expect(schema.entries[0].properties[0]).toMatchObject({
      description: "Value documentation.",
      tags: { example: ["first", "", "third"], default: "final", weight: 2 },
      defaultValue: "final",
    });
  });

  it("preserves reference-bearing semantic annotations", () => {
    const schema = generateDocsFromSource({
      source: [
        "interface Reference { label: string }",
        "interface Values { selected: Reference }",
        "interface Native {",
        "  value: Reference",
        "  tuple: [Reference, ...Reference[]]",
        '  selected: Values["selected"]',
        '  mapped: { [K in "one" | "two"]: Reference }',
        "  callable: {",
        "    /** Call documentation. */",
        "    (item: Reference): Reference",
        "  }",
        "}",
        "declare function getNative(): Native",
        "export type Props = ReturnType<typeof getNative>",
      ].join("\n"),
      typeName: "Props",
      fileName: "semantic-annotations.ts",
    });
    const properties = schema.entries[0].properties;
    const value = properties.find((property) => property.name === "value");

    expect(value?.type).toMatchObject({ kind: "reference", name: "Reference" });
    expect(properties.find((property) => property.name === "tuple")?.type.kind).toBe("tuple");
    expect(properties.find((property) => property.name === "selected")?.type).toMatchObject({
      kind: "reference",
      name: "Reference",
    });
    expect(properties.find((property) => property.name === "mapped")?.type.kind).toBe("mapped");
    expect(properties.find((property) => property.name === "callable")?.type).toMatchObject({
      kind: "object",
      properties: [
        {
          name: "__call",
          description: "Call documentation.",
          type: {
            kind: "function",
            parameters: [{ type: { kind: "reference", name: "Reference" } }],
            returnType: { kind: "reference", name: "Reference" },
          },
        },
      ],
    });
  });

  it("returns dependencies and diagnostics without exposing internal build state", () => {
    const result = generateDocsResultFromSource({
      source: [
        "declare function createProps(): { label: string }",
        "export type Props = ReturnType<typeof createProps>",
      ].join("\n"),
      typeName: "Props",
      fileName: "static-diagnostic.ts",
      config: { analysis: "static" },
    });

    expect(Object.keys(result).sort()).toEqual(["dependencyRecords", "diagnostics", "schema"]);
    expect(result.dependencyRecords).toContainEqual({
      kind: "schemaOwner",
      filePath: "static-diagnostic.ts",
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "static-extraction-incomplete",
        filePath: "static-diagnostic.ts",
      }),
    ]);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it("returns an empty schema for an unresolved target", () => {
    const schema = generateDocsFromSource({
      source: "export interface Props { label: string }",
      typeName: "MissingProps",
      fileName: "missing.ts",
    });

    expect(schema).toEqual({ version: 1, entries: [], related: [] });
  });

  it("rejects a resolver configured differently from the generation request", () => {
    const root = mkdtempSync(join(tmpdir(), "oxc-docgen-config-mismatch-"));
    const filePath = join(root, "button.ts");
    writeFileSync(filePath, "export interface ButtonProps { label: string }\n");
    const resolver = new TypeResolver(resolveConfig({ externalTypes: "reference" }));

    expect(() =>
      generateDocsWithResolver({
        filePath,
        typeName: "ButtonProps",
        config: { externalTypes: "resolve" },
        resolver,
      }),
    ).toThrow("different docgen config");

    resolver.dispose();
  });
});

const comparableEntry = (entry: DocEntry): unknown => {
  return JSON.parse(
    JSON.stringify(entry, (key, value: unknown) => {
      return key === "source" || key === "target" || key === "circular" ? undefined : value;
    }),
  );
};

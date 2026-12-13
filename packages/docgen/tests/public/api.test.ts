import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocEntry } from "../../src/index";

import {
  generateDocs,
  generateDocsFromSource,
  generateDocsResultFromSource,
} from "../../src/index";
import { createProject, writeProject } from "../support/project.test-utils";

const propertyNames = (source: string, typeName: string): string[] => {
  return generateDocsFromSource({
    source,
    typeName,
  }).entries[0].properties.map((property) => property.name);
};

const comparableEntry = (entry: DocEntry): unknown => {
  return JSON.parse(
    JSON.stringify(entry, (key, value: unknown) => {
      return key === "source" || key === "target" ? undefined : value;
    }),
  );
};

describe("[API] Documentation generation", () => {
  it("Keeps each named branch's contract alongside the merged table", () => {
    const schema = generateDocsFromSource({
      source: [
        "type Single = {",
        "  /** Single selection. @default false */",
        "  multiple?: false",
        "  value: string",
        "}",
        "type Many = { multiple: true; value: string[] }",
        "export type Props = Single | Many",
      ].join("\n"),
      typeName: "Props",
    });
    const entry = schema.entries[0];

    expect(entry.type).toMatchObject({
      kind: "union",
      members: [
        { kind: "reference", target: { name: "Single", filePath: entry.source.filePath } },
        { kind: "reference", target: { name: "Many", filePath: entry.source.filePath } },
      ],
    });
    expect(entry.properties).toMatchObject([
      { name: "multiple", optional: true },
      { name: "value", type: { kind: "union" } },
    ]);
    expect(schema.related?.find(({ name }) => name === "Single")?.properties).toMatchObject([
      { name: "multiple", optional: true, description: "Single selection.", defaultValue: "false" },
      { name: "value", type: { name: "string" } },
    ]);
    expect(schema.related?.find(({ name }) => name === "Many")?.properties).toMatchObject([
      { name: "multiple", optional: false, type: { value: "true" } },
      { name: "value", type: { kind: "array", elementType: { name: "string" } } },
    ]);
  });

  it("Links the constraint of a generic used by a property", () => {
    const schema = generateDocsFromSource({
      source:
        "type ElementName = 'a' | 'button'\nexport type Props<T extends ElementName = 'a'> = { as?: T }",
      typeName: "Props",
    });
    const entry = schema.entries[0];

    expect(entry.typeParameters).toMatchObject([
      {
        name: "T",
        constraint: {
          kind: "reference",
          target: { name: "ElementName", filePath: entry.source.filePath },
        },
        default: { kind: "literal", value: "'a'" },
      },
    ]);
    expect(entry.properties[0].type).toMatchObject({ kind: "reference", name: "T" });
    expect(schema.related).toMatchObject([{ name: "ElementName", type: { kind: "union" } }]);
  });

  describe("Schema generation", () => {
    it.each([undefined, join(process.cwd(), "sample.ts").replaceAll("\\", "/")])(
      "Preserves declaration and property paths for fileName %s",
      (fileName) => {
        const schema = generateDocsFromSource({
          fileName,
          source: "export interface Props { label: string }",
          typeName: "Props",
        });
        const entry = schema.entries[0];

        expect(entry.source.filePath).toBe(fileName ?? "anonymous.ts");
        expect(entry.properties[0].source.filePath).toBe(
          fileName ?? join(process.cwd(), "anonymous.ts").replaceAll("\\", "/"),
        );
      },
    );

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
    ])("Extracts properties from a direct %s alias", (_name, source, propertyName) => {
      const result = generateDocsResultFromSource({
        source,
        typeName: "Props",
      });
      expect(result.schema.entries[0].properties.map((property) => property.name)).toEqual([
        propertyName,
      ]);
    });

    it("Keeps a scalar indexed-access alias as a scalar schema", () => {
      const result = generateDocsResultFromSource({
        source: 'type Registry = { count: number }; export type Count = Registry["count"]',
        typeName: "Count",
      });
      expect(result.schema.entries[0].properties).toEqual([]);
      expect(result.diagnostics).toEqual([]);
    });
    it("Keeps source and file generation aligned and JSON-compatible", () => {
      const filePath = join(writeProject(), "button.ts");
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
      const fromFile = generateDocs({
        filePath,
        typeName: "ButtonProps",
      });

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
    ])("Supports the representative $name declaration", (testCase) => {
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

    it("Preserves enum auto values, numeric expressions, and unresolved initializers", () => {
      const schema = generateDocsFromSource({
        source:
          "export enum Sequence { Auto, Negative = -2, Next, Shift = 1 << 2, Unknown = external, AfterUnknown }",
        typeName: "Sequence",
        fileName: "sequence.ts",
      });

      expect(
        schema.entries[0].properties.map((property) => [property.name, property.type]),
      ).toEqual([
        [
          "Auto",
          {
            kind: "literal",
            value: "0",
          },
        ],
        [
          "Negative",
          {
            kind: "literal",
            value: "-2",
          },
        ],
        [
          "Next",
          {
            kind: "literal",
            value: "-1",
          },
        ],
        [
          "Shift",
          {
            kind: "literal",
            value: "4",
          },
        ],
        [
          "Unknown",
          {
            kind: "unresolved",
            text: "external",
          },
        ],
        [
          "AfterUnknown",
          {
            kind: "literal",
            value: "AfterUnknown",
          },
        ],
      ]);
    });

    it("Represents unions and function properties structurally", () => {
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
          {
            kind: "literal",
            value: "'primary'",
          },
          {
            kind: "literal",
            value: "'secondary'",
          },
        ],
      });
      expect(properties.onChange).toMatchObject({
        optional: true,
        type: {
          kind: "function",
          parameters: [
            {
              name: "value",
              optional: false,
              rest: false,
            },
          ],
          returnType: {
            kind: "intrinsic",
            name: "void",
          },
        },
      });
    });

    it("Documents index and call signatures of an entry in authored order", () => {
      const source = [
        "export interface WithIndex {",
        "  [key: string]: number",
        "  /** Known. */",
        "  known: number",
        "}",
        "export interface Callable {",
        "  /** Call. */",
        "  (value: string, extra?: number): number",
        "  /** Prop. */",
        "  prop: boolean",
        "}",
      ].join("\n");
      const rows = (typeName: string) => {
        return generateDocsFromSource({
          source,
          typeName,
          fileName: "signatures.ts",
        }).entries[0].properties;
      };

      expect(rows("WithIndex")).toMatchObject([
        {
          name: "[key: string]",
          type: {
            kind: "primitive",
            name: "number",
          },
        },
        {
          name: "known",
          description: "Known.",
        },
      ]);
      expect(rows("Callable")).toMatchObject([
        {
          name: "__call",
          description: "Call.",
          type: {
            kind: "function",
            parameters: [
              {
                name: "value",
                optional: false,
              },
              {
                name: "extra",
                optional: true,
                type: {
                  kind: "primitive",
                  name: "number",
                },
              },
            ],
          },
        },
        {
          name: "prop",
          description: "Prop.",
        },
      ]);
    });

    it("Reads the JSDoc of an index signature and keeps it for skipPropsWithoutDoc", () => {
      const source = [
        "export interface Documented {",
        "  /** Each entry. */",
        "  [key: string]: number",
        "}",
        "export interface Undocumented {",
        "  [key: string]: number",
        "}",
      ].join("\n");
      const rows = (typeName: string) => {
        return generateDocsFromSource({
          source,
          typeName,
          fileName: "index-signature.ts",
          config: { skipPropsWithoutDoc: true },
        }).entries[0].properties;
      };

      expect(rows("Documented")).toMatchObject([
        {
          name: "[key: string]",
          description: "Each entry.",
        },
      ]);
      expect(rows("Undocumented")).toEqual([]);
    });

    it("Drops undefined from the type of an optional parameter", () => {
      const schema = generateDocsFromSource({
        source: "export type Fn = (a: string, b?: number) => void",
        typeName: "Fn",
        fileName: "optional-parameter.ts",
      });

      expect(schema.entries[0].type).toMatchObject({
        kind: "function",
        parameters: [
          {
            name: "a",
            optional: false,
          },
          {
            name: "b",
            optional: true,
            type: {
              kind: "primitive",
              name: "number",
            },
          },
        ],
      });
    });

    it("Stops expanding objects at maxDepth and keeps references", () => {
      const schema = generateDocsFromSource({
        source: [
          "interface Item { id: string }",
          "type Loop = () => Loop",
          "export interface Props {",
          "  /** Authored. */",
          "  authored: { a: { b: { c: string } } }",
          "  /** Grid. */",
          "  grid: (Item | null)[][]",
          "  /** Loop. */",
          "  loop: Loop",
          "}",
        ].join("\n"),
        typeName: "Props",
        fileName: "depth.ts",
        config: { maxDepth: 1 },
      });
      const [authored, grid] = schema.entries[0].properties;

      expect(grid.type).toMatchObject({
        kind: "array",
        elementType: {
          kind: "array",
          elementType: {
            kind: "union",
            members: [
              {
                kind: "reference",
                name: "Item",
                target: expect.any(Object),
              },
              {
                kind: "intrinsic",
                name: "null",
              },
            ],
          },
        },
      });
      expect(schema.related?.find((entry) => entry.name === "Loop")?.type).toMatchObject({
        kind: "function",
        returnType: {
          kind: "function",
          returnType: {
            kind: "reference",
            name: "Loop",
          },
        },
      });
      expect(authored.type).toEqual({
        kind: "object",
        properties: [
          expect.objectContaining({
            name: "a",
            type: {
              kind: "object",
              properties: [
                expect.objectContaining({
                  name: "b",
                  type: {
                    kind: "unresolved",
                    text: "{ c: string; }",
                  },
                }),
              ],
            },
          }),
        ],
      });
    });

    it("Applies property filtering recursively while retaining tag-only documentation", () => {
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
          "  /** Union options. */",
          "  variant:",
          "    | {",
          "        /** Retained branch value. */",
          "        branch: string",
          "        hiddenBranch: string",
          "      }",
          "    | { other: number }",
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
        "variant",
      ]);
      expect(entry.properties.find((property) => property.name === "legacy")?.tags).toHaveProperty(
        "deprecated",
      );
      expect(nested?.type).toMatchObject({
        kind: "object",
        properties: [expect.objectContaining({ name: "retained" })],
      });
      expect(entry.properties.find((property) => property.name === "variant")?.type).toEqual({
        kind: "union",
        members: [
          expect.objectContaining({ properties: [expect.objectContaining({ name: "branch" })] }),
          expect.objectContaining({ properties: [] }),
        ],
      });
    });

    it("Documents object-like aliases built from checker-only types", () => {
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

    it.each(["Native", "Props"])("Preserves JSDoc normalization and parsers for %s", (typeName) => {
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
        tags: {
          example: ["first", "", "third"],
          default: "final",
          weight: 2,
        },
        defaultValue: "final",
      });
    });

    it("Preserves reference-bearing semantic annotations", () => {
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

      expect(value?.type).toMatchObject({
        kind: "reference",
        name: "Reference",
      });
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
              parameters: [
                {
                  type: {
                    kind: "reference",
                    name: "Reference",
                  },
                },
              ],
              returnType: {
                kind: "reference",
                name: "Reference",
              },
            },
          },
        ],
      });
    });

    it("Returns dependencies and diagnostics without exposing internal build state", () => {
      const result = generateDocsResultFromSource({
        source: "export interface Props extends Missing { label: string }",
        typeName: "Props",
        fileName: "unresolved-parent.ts",
      });

      expect(Object.keys(result).sort()).toEqual(["dependencies", "diagnostics", "schema"]);
      expect(result.dependencies).toContain("unresolved-parent.ts");
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: "type-resolution-failed" }),
      ]);
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    });

    it("Throws for a source it cannot parse or read", () => {
      expect(() => {
        return generateDocsFromSource({
          source: "export interface Props {",
          typeName: "Props",
        });
      }).toThrow("Parse errors in anonymous.ts");
      expect(() => {
        return generateDocs({
          filePath: join(writeProject(), "missing.ts"),
          typeName: "Props",
        });
      }).toThrow("Could not read source file");
    });

    it("Returns an empty schema for an unresolved target", () => {
      const schema = generateDocsFromSource({
        source: "export interface Props { label: string }",
        typeName: "MissingProps",
        fileName: "missing.ts",
      });

      expect(schema).toEqual({
        version: 1,
        entries: [],
        related: [],
      });
    });
  });

  describe("Analysis outcomes", () => {
    const conditionalSource = [
      "type ElementType = 'a' | 'button'",
      "interface AnchorProps { href: string }",
      "interface ButtonNativeProps { disabled?: boolean }",
      "type ComponentPropsWithoutRef<T extends ElementType> = T extends 'a' ? AnchorProps : ButtonNativeProps",
      "export type Target = { label: string } & ComponentPropsWithoutRef<'a'>",
    ].join("\n");
    const unionSource = (union: string) => {
      return `type SingleProps = { value?: string | null }\ntype MultipleProps = { value?: string[] }\nexport type Target = ${union}`;
    };
    const returnTypeSource =
      "declare function create(): { label: string }\nexport type Target = ReturnType<typeof create>";

    it.each([
      ["an interface", "export interface Target { label: string }", ["label"]],
      ["a primitive union alias", "export type Target = 's' | 'm'", []],
      ["a utility alias", returnTypeSource, ["label"]],
      ["a conditional helper", conditionalSource, ["label", "href"]],
      ["an object-like union alias", unionSource("SingleProps | MultipleProps"), ["value"]],
      [
        "a parenthesized object-like union",
        unionSource("(SingleProps | MultipleProps)"),
        ["value"],
      ],
      [
        "an empty object utility alias",
        "declare function create(): {}\nexport type Target = ReturnType<typeof create>",
        [],
      ],
    ] as const)("Documents %s", (_name, source, names) => {
      const root = writeProject({ "types.ts": source });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      });

      expect(result?.schema?.entries[0].properties.map((property) => property.name)).toEqual(names);
    });

    it.each([
      [
        "ReturnType with a scalar result",
        "declare function createId(): string\nexport type Target = ReturnType<typeof createId>",
        {
          kind: "primitive",
          name: "string",
        },
      ],
      [
        "keyof",
        "export interface Props { size: string }\nexport type Target = keyof Props",
        {
          kind: "literal",
          value: "'size'",
        },
      ],
      [
        "indexed access",
        "export interface Props { size: 'small' | 'large' }\nexport type Target = Props['size']",
        {
          kind: "union",
          members: [
            {
              kind: "literal",
              value: "'small'",
            },
            {
              kind: "literal",
              value: "'large'",
            },
          ],
        },
      ],
    ])("Resolves a non-object alias: %s", (_name, source, expectedType) => {
      const root = writeProject({ "types.ts": source });
      const result = createProject().getSchemaBuildResult({
        sourceFile: join(root, "types.ts"),
        typeName: "Target",
      });

      expect(result?.schema?.entries[0].type).toEqual(expectedType);
      expect(result?.schema?.entries[0].properties).toEqual([]);
    });

    it("Normalizes preset display names the same way for written and computed types", () => {
      const source = [
        "export interface StaticProps { node: React.ReactNode }",
        "declare function createProps(): { node: React.ReactNode }",
        "export type SemanticProps = ReturnType<typeof createProps>",
      ].join("\n");
      const staticType = generateDocsFromSource({
        source,
        typeName: "StaticProps",
      }).entries[0].properties[0].type;
      const semanticType = generateDocsFromSource({
        source,
        typeName: "SemanticProps",
      }).entries[0].properties[0].type;

      expect(staticType).toEqual({
        kind: "reference",
        name: "ReactNode",
      });
      expect(semanticType).toEqual(staticType);
    });
  });

  describe("Type conversion", () => {
    const propertyType = (members: string, prelude = "") => {
      return generateDocsFromSource({
        source: `${prelude}\nexport interface Props { ${members} }`,
        typeName: "Props",
      }).entries[0].properties[0].type;
    };

    it("Builds functions with unions, utilities, and callback parameters", () => {
      expect(propertyType("handler: (value: 'a' | 'b') => NonNullable<string | null>")).toEqual({
        kind: "function",
        parameters: [
          {
            name: "value",
            optional: false,
            rest: false,
            type: {
              kind: "union",
              members: [
                {
                  kind: "literal",
                  value: "'a'",
                },
                {
                  kind: "literal",
                  value: "'b'",
                },
              ],
            },
          },
        ],
        returnType: {
          kind: "reference",
          name: "NonNullable",
          typeArguments: [
            {
              kind: "union",
              members: [
                {
                  kind: "primitive",
                  name: "string",
                },
                {
                  kind: "intrinsic",
                  name: "null",
                },
              ],
            },
          ],
        },
      });
      expect(
        propertyType(
          "handler: (options: { label: string }, tuple: [id: string, flags: boolean[]], next: (payload: { ok: true }) => Promise<{ done: boolean }>, { value }: { value: string }, optional?: number, ...items: Array<{ id: string }>) => void",
        ),
      ).toMatchObject({
        kind: "function",
        parameters: [
          {
            name: "options",
            type: {
              kind: "object",
              properties: [{ name: "label" }],
            },
          },
          {
            name: "tuple",
            type: {
              kind: "tuple",
              elements: [
                {
                  kind: "primitive",
                  name: "string",
                },
                {
                  kind: "array",
                  elementType: {
                    kind: "primitive",
                    name: "boolean",
                  },
                },
              ],
            },
          },
          {
            name: "next",
            type: {
              kind: "function",
              parameters: [{ type: { kind: "object" } }],
              returnType: {
                kind: "reference",
                name: "Promise",
                typeArguments: [
                  {
                    kind: "object",
                    properties: [{ name: "done" }],
                  },
                ],
              },
            },
          },
          {
            name: "{ value }",
            optional: false,
            rest: false,
          },
          {
            name: "optional",
            optional: true,
            rest: false,
          },
          {
            name: "items",
            rest: true,
            type: {
              kind: "array",
              elementType: { kind: "object" },
            },
          },
        ],
        returnType: {
          kind: "intrinsic",
          name: "void",
        },
      });
    });

    it("Preserves named optional and rest tuple elements containing references", () => {
      expect(
        propertyType(
          "items: [first: Item, second?: Item, ...rest: Item[]]",
          "interface Item { id: string }",
        ),
      ).toMatchObject({
        kind: "tuple",
        elements: [
          {
            kind: "reference",
            name: "Item",
          },
          {
            kind: "reference",
            name: "Item",
          },
          {
            kind: "rest",
            type: {
              kind: "array",
              elementType: {
                kind: "reference",
                name: "Item",
              },
            },
          },
        ],
      });
    });

    it("Builds object literal property, method, index, and call signatures", () => {
      const type = propertyType(
        "options: {\n  /** Display label. */\n  label?: string\n  submit(value: number): boolean\n  [key: string]: Payload\n  (value: Payload): Payload\n}",
        "interface Payload { id: string }",
      );

      expect(type).toMatchObject({
        kind: "object",
        properties: [
          {
            name: "label",
            description: "Display label.",
            optional: true,
          },
          {
            name: "submit",
            type: {
              kind: "function",
              returnType: {
                kind: "primitive",
                name: "boolean",
              },
            },
          },
          {
            name: "[key: string]",
            type: {
              kind: "reference",
              name: "Payload",
            },
          },
          {
            name: "__call",
            type: {
              kind: "function",
              parameters: [
                {
                  name: "value",
                  type: {
                    kind: "reference",
                    name: "Payload",
                  },
                },
              ],
              returnType: {
                kind: "reference",
                name: "Payload",
              },
            },
          },
        ],
      });
    });
  });

  describe("Heritage", () => {
    it("Merges multi-level inherited interface properties with generic substitution", () => {
      const root = writeProject({
        "base.ts": [
          "export interface GrandProps {",
          "  /** Grand property. */",
          "  grand: boolean",
          "}",
          "export interface BaseProps<T = 'default'> extends GrandProps {",
          "  /** Generic value. */",
          "  value: T",
          "  nested: { items: T[] }",
          "}",
        ].join("\n"),
        "middle.ts":
          "import type { BaseProps } from './base'\nexport interface MiddleProps extends BaseProps<'resolved'> { middle: number }",
        "public.ts":
          "import type { MiddleProps } from './middle'\nexport interface PublicProps extends MiddleProps { own: string }",
      });
      const properties = generateDocs({
        filePath: join(root, "public.ts"),
        typeName: "PublicProps",
      }).entries[0].properties;
      const resolved = {
        kind: "literal",
        value: "'resolved'",
      };

      expect(properties.map((property) => property.name)).toEqual([
        "grand",
        "value",
        "nested",
        "middle",
        "own",
      ]);
      expect(properties[1].type).toEqual(resolved);
      expect(properties[2].type).toMatchObject({
        kind: "object",
        properties: [
          {
            name: "items",
            type: {
              kind: "array",
              elementType: resolved,
            },
          },
        ],
      });
    });

    it("Extracts inherited object properties from generic type aliases", () => {
      const root = writeProject({
        "base.ts": "export type AliasBase<T> = {\n  /** Alias property. */\n  alias: T\n}",
        "public.ts":
          "import type { AliasBase } from './base'\nexport interface PublicProps extends AliasBase<'alias-value'> { own: string }",
      });
      const properties = generateDocs({
        filePath: join(root, "public.ts"),
        typeName: "PublicProps",
      }).entries[0].properties;

      expect(properties.map((property) => property.name)).toEqual(["alias", "own"]);
      expect(properties[0]).toMatchObject({
        description: "Alias property.",
        type: {
          kind: "literal",
          value: "'alias-value'",
        },
      });
    });

    it("Substitutes swapped type parameters without cycling", () => {
      const properties = generateDocsFromSource({
        source:
          "interface Inner<A, B> { a: A; b: B }\nexport interface Outer<A, B> extends Inner<B, A> {}",
        typeName: "Outer",
      }).entries[0].properties;

      expect(properties.map((property) => [property.name, property.type])).toEqual([
        [
          "a",
          {
            kind: "reference",
            name: "B",
          },
        ],
        [
          "b",
          {
            kind: "reference",
            name: "A",
          },
        ],
      ]);
    });

    it("Does not duplicate a property declared by several heritage parents", () => {
      expect(
        propertyNames(
          "interface A { id?: string; a: string }\ninterface B { id?: string; b: string }\nexport interface X extends A, B { x: string }",
          "X",
        ),
      ).toEqual(["id", "a", "b", "x"]);
    });

    it("Merges repeated interface declarations", () => {
      expect(
        propertyNames(
          "interface Base { base: string }\nexport interface Props { first: string }\nexport interface Props extends Base { second: number }",
          "Props",
        ),
      ).toEqual(["base", "first", "second"]);
    });

    it("Skips only properties declared outside the project", () => {
      const root = writeProject({
        "node_modules/external-lib/package.json": JSON.stringify({ types: "index.d.ts" }),
        "node_modules/external-lib/index.d.ts":
          "export interface ExternalProps { external: string }",
        "src/base.ts": "export interface BaseProps { id: string }",
        "src/button.ts": [
          "import type { ExternalProps } from 'external-lib'",
          "import type { BaseProps } from './base'",
          "export interface ButtonProps extends BaseProps, ExternalProps { label: string }",
        ].join("\n"),
      });
      const schema = generateDocs({
        filePath: join(root, "src", "button.ts"),
        typeName: "ButtonProps",
        config: {
          externalTypes: "resolve",
          skipPropsFromExternalFiles: true,
        },
      });

      expect(schema.entries[0].properties.map((property) => property.name)).toEqual([
        "id",
        "label",
      ]);
    });
  });
});

import { describe, expect, it } from "vitest";

import { buildStaticFnParams } from "../../src/builders/static-function-params";
import { buildDocType, resolveTypeName } from "../../src/builders/type-builder";
import { collectStaticTypeReferenceNames } from "../../src/model/static-type-references";
import { resolveConfig } from "../../src/public/config";
import { findTypeDeclaration, parseSource } from "../../src/resolver/parser";

function typeAliasAnnotation(source: string, typeName: string) {
  const parsed = parseSource(source, "type-builder.ts");
  const found = findTypeDeclaration(parsed, typeName);
  if (!found || found.decl.type !== "TSTypeAliasDeclaration") {
    throw new Error(`Missing type alias ${typeName}`);
  }
  return { parsed, type: found.decl.typeAnnotation };
}

describe("type builder", () => {
  it("builds structured utility and function DocType output", () => {
    const { parsed, type } = typeAliasAnnotation(
      `
        type Handler = (value: 'a' | 'b') => NonNullable<string | null>
      `,
      "Handler",
    );

    expect(
      buildDocType({
        tsType: type,
        parsed,
        filePath: parsed.fileName,
        config: resolveConfig(),
      }),
    ).toEqual({
      kind: "function",
      parameters: [
        {
          name: "value",
          optional: false,
          rest: false,
          type: {
            kind: "union",
            members: [
              { kind: "literal", value: "'a'" },
              { kind: "literal", value: "'b'" },
            ],
          },
        },
      ],
      returnType: { kind: "primitive", name: "string" },
    });
  });

  it("recursively builds callback parameter DocType output", () => {
    const { parsed, type } = typeAliasAnnotation(
      `
        type Handler = (
          options: { label: string; nested?: { count: number } },
          tuple: [id: string, flags: boolean[]],
          next: (payload: { ok: true }) => Promise<{ done: boolean }>,
          ...items: Array<{ id: string }>
        ) => void
      `,
      "Handler",
    );

    const result = buildDocType({
      tsType: type,
      parsed,
      filePath: parsed.fileName,
      config: resolveConfig({ maxDepth: 6 }),
    });

    expect(result.kind).toBe("function");
    if (result.kind !== "function") return;
    expect(result.parameters.map((parameter) => parameter.name)).toEqual([
      "options",
      "tuple",
      "next",
      "items",
    ]);

    expect(result.parameters[0].type.kind).toBe("object");
    if (result.parameters[0].type.kind === "object") {
      expect(result.parameters[0].type.properties.map((property) => property.name)).toEqual([
        "label",
        "nested",
      ]);
      expect(result.parameters[0].type.properties[1].type.kind).toBe("object");
    }

    expect(result.parameters[1].type.kind).toBe("tuple");
    if (result.parameters[1].type.kind === "tuple") {
      expect(result.parameters[1].type.elements).toEqual([
        { kind: "primitive", name: "string" },
        { kind: "array", elementType: { kind: "primitive", name: "boolean" } },
      ]);
    }

    expect(result.parameters[2].type.kind).toBe("function");
    if (result.parameters[2].type.kind === "function") {
      expect(result.parameters[2].type.parameters[0].type.kind).toBe("object");
      expect(result.parameters[2].type.returnType).toEqual({
        kind: "reference",
        name: "Promise",
        typeArguments: [
          {
            kind: "object",
            properties: [
              {
                name: "done",
                type: { kind: "primitive", name: "boolean" },
                optional: false,
                readonly: false,
                description: "",
                tags: {},
                defaultValue: undefined,
                source: { filePath: "type-builder.ts", line: 5, column: 53 },
              },
            ],
          },
        ],
      });
    }

    expect(result.parameters[3].rest).toBe(true);
    expect(result.parameters[3].type.kind).toBe("array");
    if (result.parameters[3].type.kind === "array") {
      expect(result.parameters[3].type.elementType.kind).toBe("object");
    }
  });

  it("preserves named optional and rest tuple elements containing references", () => {
    const { parsed, type } = typeAliasAnnotation(
      "type Item = { id: string }; type Items = [first: Item, second?: Item, ...rest: Item[]]",
      "Items",
    );
    const result = buildDocType({
      tsType: type,
      parsed,
      filePath: parsed.fileName,
      config: resolveConfig(),
    });

    expect(result).toEqual({
      kind: "tuple",
      elements: [
        { kind: "reference", name: "Item" },
        { kind: "reference", name: "Item" },
        { kind: "rest", type: { kind: "array", elementType: { kind: "reference", name: "Item" } } },
      ],
    });
  });

  it("preserves required, optional, default, rest, and destructured parameter fallbacks", () => {
    const parsed = parseSource(
      "function example(required: string, optional?: number, defaulted = true, ...rest: string[]) {}\nfunction destructured({ value }: { value: string }) {}",
      "params.ts",
    );
    const [example, destructured] = parsed.program.body;
    if (example.type !== "FunctionDeclaration" || destructured.type !== "FunctionDeclaration") {
      throw new Error("Expected function declarations");
    }
    const buildType = (type: Parameters<typeof buildDocType>[0]["tsType"]) =>
      buildDocType({ tsType: type, parsed, filePath: parsed.fileName, config: resolveConfig() });
    expect(buildStaticFnParams(example.params, { buildType })).toEqual([
      {
        name: "required",
        type: { kind: "primitive", name: "string" },
        optional: false,
        rest: false,
      },
      {
        name: "optional",
        type: { kind: "primitive", name: "number" },
        optional: true,
        rest: false,
      },
      { name: "defaulted", type: { kind: "intrinsic", name: "any" }, optional: true, rest: false },
      {
        name: "rest",
        type: { kind: "array", elementType: { kind: "primitive", name: "string" } },
        optional: false,
        rest: true,
      },
    ]);
    expect(buildStaticFnParams(destructured.params, { buildType })).toEqual([
      { name: "<param>", type: { kind: "intrinsic", name: "any" }, optional: false, rest: false },
    ]);
  });

  it("builds object types with source-aware properties", () => {
    const { parsed, type } = typeAliasAnnotation(
      `
        type Options = {
          /** Display label. */
          label?: string
          submit(value: number): boolean
        }
      `,
      "Options",
    );

    const result = buildDocType({
      tsType: type,
      parsed,
      filePath: parsed.fileName,
      config: resolveConfig(),
    });

    expect(result.kind).toBe("object");
    if (result.kind !== "object") return;
    expect(result.properties.map((property) => property.name)).toEqual(["label", "submit"]);
    expect(result.properties[0].description).toBe("Display label.");
    expect(result.properties[0].source.filePath).toBe("type-builder.ts");
    expect(result.properties[1].type.kind).toBe("function");
  });

  it("builds type literal call and index signatures through the shared static property path", () => {
    const { parsed, type } = typeAliasAnnotation(
      `
        type CallableMap = {
          [key: string]: number
          (value: string): boolean
        }
      `,
      "CallableMap",
    );

    const result = buildDocType({
      tsType: type,
      parsed,
      filePath: parsed.fileName,
      config: resolveConfig(),
    });

    expect(result.kind).toBe("object");
    if (result.kind !== "object") return;
    expect(result.properties.map((property) => property.name)).toEqual(["[key: string]", "__call"]);
    expect(result.properties[0].type).toEqual({ kind: "primitive", name: "number" });
    expect(result.properties[1].type).toEqual({
      kind: "function",
      parameters: [
        {
          name: "value",
          optional: false,
          rest: false,
          type: { kind: "primitive", name: "string" },
        },
      ],
      returnType: { kind: "primitive", name: "boolean" },
    });
  });

  it("retains references in index and call signatures", () => {
    const { parsed, type } = typeAliasAnnotation(
      "type Payload = { id: string }; type CallableMap = { [key: string]: Payload; (value: Payload): Payload }",
      "CallableMap",
    );
    const declaration = findTypeDeclaration(parsed, "CallableMap");
    if (!declaration) throw new Error("Missing CallableMap declaration");
    expect(collectStaticTypeReferenceNames(declaration.decl)).toEqual(new Set(["Payload"]));

    const result = buildDocType({
      tsType: type,
      parsed,
      filePath: parsed.fileName,
      config: resolveConfig(),
    });
    expect(result.kind).toBe("object");
    if (result.kind !== "object") return;
    expect(result.properties.map((property) => property.name)).toEqual(["[key: string]", "__call"]);
    expect(result.properties[0].type).toEqual({ kind: "reference", name: "Payload" });
    expect(result.properties[1].type).toEqual({
      kind: "function",
      parameters: [
        {
          name: "value",
          optional: false,
          rest: false,
          type: { kind: "reference", name: "Payload" },
        },
      ],
      returnType: { kind: "reference", name: "Payload" },
    });
  });

  it("resolves qualified type names", () => {
    const { type } = typeAliasAnnotation("type Qualified = React.ReactNode", "Qualified");
    expect(type.type).toBe("TSTypeReference");
    if (type.type === "TSTypeReference") {
      expect(resolveTypeName(type.typeName)).toBe("React.ReactNode");
    }
  });
});

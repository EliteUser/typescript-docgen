import { describe, expect, it } from "vitest";

import { createIntersectionDocType, createUnionDocType } from "../../src/model";

describe("[Utils] DocType factories", () => {
  it("Keeps the first exact member, order, and one-level union flattening", () => {
    const first = {
      kind: "reference" as const,
      name: "Token",
    };
    const duplicate = {
      kind: "reference" as const,
      name: "Token",
    };
    const differentKind = {
      kind: "primitive" as const,
      name: "Token",
    };
    const nested = createUnionDocType([first, differentKind]);
    const result = createUnionDocType([first, duplicate, nested]);
    expect(result.kind).toBe("union");

    if (result.kind !== "union") {
      return;
    }

    expect(result.members).toEqual([first, differentKind]);
    expect(result.members[0]).toBe(first);
    expect(createUnionDocType([])).toEqual({
      kind: "union",
      members: [],
    });
    expect(createUnionDocType([first])).toEqual({
      kind: "union",
      members: [first],
    });
  });

  it("Keeps structurally distinct intersections and the first member identity", () => {
    const first = {
      kind: "array" as const,
      elementType: {
        kind: "primitive" as const,
        name: "string",
      },
    };
    const duplicate = {
      kind: "array" as const,
      elementType: {
        kind: "primitive" as const,
        name: "string",
      },
    };
    const distinct = {
      kind: "array" as const,
      elementType: {
        kind: "primitive" as const,
        name: "number",
      },
    };
    const result = createIntersectionDocType([first, duplicate, distinct]);
    expect(result.kind).toBe("intersection");

    if (result.kind !== "intersection") {
      return;
    }

    expect(result.members).toEqual([first, distinct]);
    expect(result.members[0]).toBe(first);
    expect(createIntersectionDocType([])).toEqual({
      kind: "intersection",
      members: [],
    });
  });
});

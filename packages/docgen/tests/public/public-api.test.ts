import { describe, expect, expectTypeOf, it } from "vitest";

import type { DocSchema } from "../../src/index";

import * as docgen from "../../src/index";

describe("[API] Public surface", () => {
  it("Exports only the supported runtime entry points", () => {
    expect(Object.keys(docgen).sort()).toEqual([
      "DEFAULT_CONFIG",
      "DocgenProject",
      "formatDocgenDiagnostic",
      "generateDocs",
      "generateDocsFromSource",
      "generateDocsResultFromSource",
      "getDocs",
      "resolveConfig",
    ]);
  });

  it("Types the docs of a batch entry as the schema, whatever the target carries", () => {
    const batch = () => {
      return docgen.getDocs([{ path: "./item", symbol: "Item", docs: "legacy", label: "Item" }]);
    };

    expectTypeOf<ReturnType<typeof batch>[0]["docs"]>().toEqualTypeOf<DocSchema>();
    expectTypeOf<ReturnType<typeof batch>[0]["label"]>().toEqualTypeOf<"Item">();
  });
});

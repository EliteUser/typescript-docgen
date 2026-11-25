import { describe, expect, it } from "vitest";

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
});

import { describe, expect, it } from "vitest";

import { normalizePath } from "../../src/utils/path-utils";

describe("path utilities", () => {
  it("normalizes Windows separators to slash-separated cache keys", () => {
    expect(normalizePath("C:\\repo\\src\\button.ts")).toBe("C:/repo/src/button.ts");
  });
});

import { describe, expect, it } from "vitest";

import { normalizePath } from "../../src/utils";

describe("[Utils] Path utilities", () => {
  it("Normalizes Windows separators to slash-separated cache keys", () => {
    expect(normalizePath("C:\\repo\\src\\button.ts")).toBe("C:/repo/src/button.ts");
  });
});

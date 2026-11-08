import { describe, expect, it } from "vitest";

import { matchesGlob, normalizePath, uniqueFiles } from "../../src/utils/path-utils";

describe("path utilities", () => {
  it("normalizes Windows separators to slash-separated cache keys", () => {
    expect(normalizePath("C:\\repo\\src\\button.ts")).toBe("C:/repo/src/button.ts");
  });

  it("deduplicates nonempty file paths after slash normalization in first-seen order", () => {
    expect(uniqueFiles([undefined, "", "C:\\repo\\a.ts", "C:/repo/a.ts", "./b.ts"])).toEqual([
      "C:/repo/a.ts",
      "./b.ts",
    ]);
  });

  it.each([
    ["src/button.ts", "src/*.ts", true],
    ["src/components/button.ts", "src/*.ts", false],
    ["src/components/button.ts", "src/**/*.ts", true],
    ["src/button.ts", "src/**/*.ts", true],
    ["src/components/button.ts", "src\\**\\*.ts", true],
    ["src/a.ts", "src/?.ts", true],
    ["src/ab.ts", "src/?.ts", false],
    ["src/nested/a.ts", "src/?.ts", false],
    ["src/button.tsx", "src/*.{ts,tsx}", true],
    ["src/button.ts", "src/[ab]*.ts", true],
    ["src/card.ts", "src/[ab]*.ts", false],
    ["src/button.tsx", "src/*.@(ts|tsx)", true],
    [".hidden/button.ts", "**/*.ts", true],
  ])("matches %s against %s: %s", (path, pattern, expected) => {
    expect(matchesGlob(path, pattern)).toBe(expected);
  });
});

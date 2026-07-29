import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/public/config";
import { scanProjectFiles } from "../../src/resolver/project-file-scanner";
import { normalizePath } from "../../src/utils/path-utils";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe("scanProjectFiles", () => {
  it("applies include and exclude patterns with exclusion precedence", () => {
    const root = createRoot();
    writeSource(root, "src/button.ts");
    writeSource(root, "src/link.tsx");
    writeSource(root, "src/generated/internal.ts");
    writeSource(root, "dist/output.ts");
    writeSource(root, "node_modules/pkg/index.ts");

    const files = relativeFiles(
      root,
      scanProjectFiles(
        root,
        resolveConfig({
          include: ["{src,dist}/**/*.{ts,tsx}"],
          exclude: ["src/generated/**", "dist/**"],
        }),
      ),
    );

    expect(files).toEqual(["src/button.ts", "src/link.tsx"]);
  });

  it("supports character classes and extglobs", () => {
    const root = createRoot();
    writeSource(root, "src/apple.ts");
    writeSource(root, "src/button.tsx");
    writeSource(root, "src/card.ts");
    writeSource(root, "src/apple.js");

    const files = relativeFiles(
      root,
      scanProjectFiles(
        root,
        resolveConfig({
          include: ["src/[ab]*.@(ts|tsx)"],
          exclude: [],
        }),
      ),
    );

    expect(files).toEqual(["src/apple.ts", "src/button.tsx"]);
  });

  it("treats an empty include list as all TypeScript sources and returns sorted paths", () => {
    const root = createRoot();
    writeSource(root, "zeta.ts");
    writeSource(root, ".hidden/alpha.tsx");
    writeSource(root, "src/types.d.ts");

    const files = relativeFiles(
      root,
      scanProjectFiles(root, resolveConfig({ include: [], exclude: [] })),
    );

    expect(files).toEqual([".hidden/alpha.tsx", "zeta.ts"]);
  });

  it("reports a missing project root instead of returning a partial result", () => {
    const missingRoot = join(tmpdir(), `oxc-docgen-missing-${Date.now()}`);

    expect(() => scanProjectFiles(missingRoot, resolveConfig())).toThrow(
      `Failed to scan project files under "${normalizePath(missingRoot)}"`,
    );
  });
});

const createRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "oxc-docgen-scan-"));
  roots.push(root);
  return root;
};

const writeSource = (root: string, relativePath: string): void => {
  const filePath = join(root, relativePath);
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, "export interface Props {}\n");
};

const relativeFiles = (root: string, files: string[]): string[] => {
  const normalizedRoot = normalizePath(root);
  return files.map((file) => normalizePath(file).slice(normalizedRoot.length + 1));
};

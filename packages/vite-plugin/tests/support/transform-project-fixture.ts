import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TransformProjectFixture = {
  root: string;
  leafFile: string;
  targetFile: string;
  consumerFile: string;
  consumerCode: string;
};

export const createTransformProjectFixture = (prefix: string): TransformProjectFixture => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const srcDir = join(root, "src");
  const modelDir = join(srcDir, "models");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { moduleResolution: "Bundler" }, include: ["src/**/*.ts"] }),
  );

  const leafFile = join(srcDir, "leaf.ts");
  writeFileSync(leafFile, "export interface LeafProps { token?: string }\n");
  for (let index = 0; index < 100; index++) {
    writeFileSync(
      join(modelDir, `model-${index}.ts`),
      `export interface Model${index} { id: string }\n`,
    );
  }

  const targetFile = join(srcDir, "target.ts");
  writeFileSync(
    targetFile,
    [
      "import type { LeafProps } from './leaf'",
      "import type { Model0 } from './models/model-0'",
      "export interface TargetProps extends LeafProps {",
      "  label: string",
      "  model?: Model0",
      "}",
    ].join("\n"),
  );

  const consumerFile = join(srcDir, "consumer.ts");
  const consumerCode = [
    "import { getDocs } from '@synthfall/oxc-ts-docgen'",
    `import type { TargetProps } from '${targetFile.replace(/\\/g, "/")}'`,
    "export const docs = getDocs<TargetProps>()",
  ].join("\n");
  writeFileSync(consumerFile, consumerCode);

  return { root, leafFile, targetFile, consumerFile, consumerCode };
};

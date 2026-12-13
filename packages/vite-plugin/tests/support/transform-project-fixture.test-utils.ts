import { resolveConfig } from "@synthfall/typescript-docgen";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ScaledProject } from "../../../docgen/tests/support/perf.test-utils";

import { writeScaledProject } from "../../../docgen/tests/support/perf.test-utils";
import { TypeRegistry } from "../../src/registry";

type TransformProjectFixture = ScaledProject & {
  consumerFile: string;
  consumerCode: string;
};

type WarmTransformProject = {
  fixture: TransformProjectFixture;
  registry: TypeRegistry;
  dispose: () => void;
};

/**
 * The transform project with a registry that has already built the target schema.
 */
export const createWarmTransformProject = (): WarmTransformProject => {
  const fixture = createTransformProjectFixture();
  const registry = new TypeRegistry({
    config: resolveConfig(),
    rootDir: fixture.root,
  });
  registry.getSchema("TargetProps", fixture.targetFile);

  return {
    fixture,
    registry,
    dispose: () => {
      registry.dispose();
      rmSync(fixture.root, {
        force: true,
        recursive: true,
      });
    },
  };
};

/**
 * The core scaled project plus a consumer module that requests its target type.
 */
const createTransformProjectFixture = (): TransformProjectFixture => {
  const project = writeScaledProject(100);
  const consumerFile = join(project.root, "src", "consumer.ts");
  const consumerCode = [
    GET_DOCS_IMPORT,
    `import type { TargetProps } from '${project.targetFile.replace(/\\/g, "/")}'`,
    "export const docs = getDocs<TargetProps>()",
  ].join("\n");
  writeFileSync(consumerFile, consumerCode);

  return {
    ...project,
    consumerFile,
    consumerCode,
  };
};

/**
 * Parses the first inline `JSON.parse("...")` schema emitted by a transform.
 */
export const parseInlineSchema = (code: string) => {
  const match = code.match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);

  if (!match) {
    throw new Error("Expected inline JSON.parse output");
  }

  return JSON.parse(JSON.parse(match[1]));
};

export const GET_DOCS_IMPORT = "import { getDocs } from '@synthfall/typescript-docgen'";

/**
 * Builds consumer module source that imports `getDocs` before the given lines.
 */
export const consumerCode = (...lines: string[]): string => {
  return [GET_DOCS_IMPORT, ...lines].join("\n");
};

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

import type { DocgenConfig, DocgenProjectBuildMode } from "../../src/index";

import { DocgenProject, resolveConfig } from "../../src/index";

const roots: string[] = [];
const projects: DocgenProject[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) project.dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export const normalize = (path: string): string => path.replace(/\\/g, "/");

/**
 * Writes files relative to `root`, creating parent directories.
 */
export const writeFiles = (root: string, files: Record<string, string>): void => {
  for (const [relativePath, source] of Object.entries(files)) {
    const filePath = join(root, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, source);
  }
};

/**
 * Creates a temporary project removed after the current test.
 */
export const writeProject = (files: Record<string, string> = {}): string => {
  const root = mkdtempSync(join(tmpdir(), "oxc-docgen-test-"));
  roots.push(root);
  writeFiles(root, files);
  return root;
};

/**
 * Creates and initializes a project disposed after the current test.
 */
export const createProject = (
  root: string,
  config: Partial<DocgenConfig> = {},
  buildMode: DocgenProjectBuildMode = "indexOnly",
): DocgenProject => {
  const project = new DocgenProject({ config: resolveConfig(config), buildMode });
  projects.push(project);
  project.initialize(root);
  return project;
};

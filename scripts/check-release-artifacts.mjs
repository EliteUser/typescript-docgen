import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkPackedConsumer, errorMessage, readManifest } from "./check-packed-consumer.mjs";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const failures = [];

/**
 * Collects the package-relative `./` paths referenced anywhere in a manifest value.
 */
const collectFileReferences = (value, references = new Set()) => {
  if (typeof value === "string") {
    if (value.startsWith("./")) {
      references.add(value.slice(2));
    }
  } else if (value && typeof value === "object") {
    for (const nestedValue of Object.values(value)) {
      collectFileReferences(nestedValue, references);
    }
  }
  return references;
};

const checkPackage = (packageDir, manifest) => {
  const packageName = manifest.name ?? packageDir;
  const packagePath = (filePath) => join(workspaceRoot, packageDir, filePath);

  if (
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 1 ||
    manifest.files[0] !== "dist"
  ) {
    failures.push(
      `${packageName} must publish only the generated dist directory through package.json files field.`,
    );
  }

  const { main, module, types, typings, bin, exports } = manifest;
  for (const filePath of collectFileReferences([main, module, types, typings, bin, exports])) {
    const relativePath = join(packageDir, filePath);
    if (!filePath.startsWith("dist/")) {
      failures.push(
        `${packageName} package manifest references ${filePath}, but only dist is published.`,
      );
    }
    try {
      if (!statSync(packagePath(filePath)).isFile()) {
        failures.push(`${packageName} expected ${relativePath} to be a file.`);
      }
    } catch {
      failures.push(`${packageName} package manifest references missing file ${relativePath}.`);
    }
  }

  for (const filePath of collectFileReferences(bin)) {
    if (!readFileSync(packagePath(filePath), "utf-8").startsWith("#!/usr/bin/env node")) {
      failures.push(
        `${packageName} CLI artifact ${join(packageDir, filePath)} must start with a node shebang.`,
      );
    }
  }

  if (manifest.name !== "@synthfall/typescript-docgen") {
    return;
  }
  if (!types) {
    failures.push(`${packageName} must declare a types entry.`);
    return;
  }
  const rootExport = exports?.["."];
  for (const filePath of new Set([types, rootExport?.import?.types, rootExport?.require?.types])) {
    if (!filePath) {
      continue;
    }
    const source = readFileSync(packagePath(filePath), "utf-8");
    if (/\bTypeScript\.\w|from "typescript"/.test(source)) {
      failures.push(`${packageName} declaration ${filePath} exposes internal TypeScript types.`);
    }
  }
};

const packageDirs = [];
for (const entry of readdirSync(join(workspaceRoot, "packages"), { withFileTypes: true })) {
  if (!entry.isDirectory()) {
    continue;
  }
  const packageDir = join("packages", entry.name);
  const manifest = readManifest(join(workspaceRoot, packageDir));
  if (manifest.private === true) {
    continue;
  }
  packageDirs.push(packageDir);
  checkPackage(packageDir, manifest);
}

try {
  checkPackedConsumer({
    packageDirs,
    workspaceRoot,
    viteVersion: process.env.DOCGEN_VITE_VERSION,
  });
} catch (error) {
  failures.push(`Packed consumer smoke test failed: ${errorMessage(error)}`);
}

if (failures.length > 0) {
  console.error("Release artifact check failed:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exitCode = 1;
} else {
  console.log("Release artifact check passed.");
}

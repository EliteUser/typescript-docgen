import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const pnpmPath = process.env.npm_execpath;
const HOSTILE_DESCRIPTION =
  'quote " backtick ` interpolation ${value} </script> line\u2028separator\u2029end';
const pnpmExecutable = pnpmPath
  ? /\.[cm]?js$/u.test(pnpmPath)
    ? {
        args: [pnpmPath],
        command: process.execPath,
      }
    : pnpmPath.endsWith(".cmd")
      ? {
          args: ["/d", "/s", "/c", pnpmPath],
          command: process.env.ComSpec ?? "cmd.exe",
        }
      : {
          args: [],
          command: pnpmPath,
        }
  : process.platform === "win32"
    ? {
        args: ["/d", "/s", "/c", "pnpm"],
        command: process.env.ComSpec ?? "cmd.exe",
      }
    : {
        args: [],
        command: "pnpm",
      };

export const checkPackedConsumer = (options) => {
  const { packageDirs, workspaceRoot, viteVersion } = options;
  const consumerDir = mkdtempSync(join(tmpdir(), "oxc-ts-docgen-release-"));
  const packsDir = join(consumerDir, "packs");

  try {
    mkdirSync(packsDir);
    const manifests = new Map();
    const tarballs = new Map();

    for (const packageDir of packageDirs) {
      const packageRoot = join(workspaceRoot, packageDir);
      const manifest = readManifest(packageRoot);
      runPnpm(["pack", "--pack-destination", packsDir], packageRoot);
      manifests.set(manifest.name, manifest);
      tarballs.set(manifest.name, join(packsDir, packageTarballName(manifest)));
    }

    checkPackedWorkspaceDependency({
      manifests,
      tarballs,
    });
    writePackedConsumerFiles({
      consumerDir,
      manifests,
      tarballs,
      viteVersion,
      rootManifest: readManifest(workspaceRoot),
    });
    runPnpm(
      ["install", "--prefer-offline", "--no-frozen-lockfile", "--ignore-scripts"],
      consumerDir,
    );
    runPackedConsumerSmokeTests(consumerDir);
  } catch (error) {
    throw new Error(commandErrorMessage(error));
  } finally {
    rmSync(consumerDir, {
      force: true,
      recursive: true,
    });
  }
};

const readManifest = (packageRoot) => {
  return JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf-8"));
};

const packageTarballName = (manifest) => {
  const packageSlug = manifest.name.replace(/^@/, "").replaceAll("/", "-");

  return `${packageSlug}-${manifest.version}.tgz`;
};

const checkPackedWorkspaceDependency = (options) => {
  const { manifests, tarballs } = options;
  const viteTarball = tarballs.get("@synthfall/oxc-ts-docgen-vite");

  if (!viteTarball) {
    throw new Error("Expected the packed Vite adapter tarball.");
  }

  const packedManifest = JSON.parse(readTarEntry(viteTarball, "package/package.json"));
  const expectedVersion = manifests.get("@synthfall/oxc-ts-docgen")?.version;
  const packedVersion = packedManifest.dependencies?.["@synthfall/oxc-ts-docgen"];

  if (!expectedVersion || packedVersion !== expectedVersion) {
    throw new Error(
      `Packed Vite adapter must depend on @synthfall/oxc-ts-docgen ${String(expectedVersion)}, received ${String(packedVersion)}.`,
    );
  }
};

const readTarEntry = (archivePath, expectedPath) => {
  const archive = gunzipSync(readFileSync(archivePath));
  let offset = 0;

  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    const name = readTarString(header.subarray(0, 100));

    if (!name) {
      break;
    }

    const sizeText = readTarString(header.subarray(124, 136));
    const size = Number.parseInt(sizeText, 8);
    const contentOffset = offset + 512;

    if (name === expectedPath) {
      return archive.subarray(contentOffset, contentOffset + size).toString("utf-8");
    }

    offset = contentOffset + Math.ceil(size / 512) * 512;
  }

  throw new Error(`Packed archive ${archivePath} does not contain ${expectedPath}.`);
};

const readTarString = (value) => {
  const nullIndex = value.indexOf(0);
  const end = nullIndex === -1 ? value.length : nullIndex;

  return value.subarray(0, end).toString("utf-8").trim();
};

const writePackedConsumerFiles = (options) => {
  const { consumerDir, manifests, tarballs, viteVersion, rootManifest } = options;
  const coreTarball = tarballs.get("@synthfall/oxc-ts-docgen");
  const viteTarball = tarballs.get("@synthfall/oxc-ts-docgen-vite");
  const coreManifest = manifests.get("@synthfall/oxc-ts-docgen");
  const viteManifest = manifests.get("@synthfall/oxc-ts-docgen-vite");

  if (!coreTarball || !viteTarball || !coreManifest || !viteManifest) {
    throw new Error("Expected both publishable package tarballs and manifests.");
  }

  writeFileSync(
    join(consumerDir, "package.json"),
    `${JSON.stringify(
      {
        name: "oxc-ts-docgen-release-consumer",
        private: true,
        type: "module",
        dependencies: {
          "@types/node": viteManifest.devDependencies["@types/node"],
          "@vitejs/plugin-vue": rootManifest.devDependencies["@vitejs/plugin-vue"],
          "@synthfall/oxc-ts-docgen": `file:${coreTarball}`,
          "@synthfall/oxc-ts-docgen-vite": `file:${viteTarball}`,
          typescript: coreManifest.dependencies.typescript,
          vite: viteVersion ?? viteManifest.devDependencies.vite,
          vue: rootManifest.devDependencies.vue,
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(consumerDir, "pnpm-workspace.yaml"),
    `packages: []\n\noverrides:\n  "@synthfall/oxc-ts-docgen": "file:${coreTarball.replaceAll("\\", "/")}"\n`,
  );
  writeFileSync(
    join(consumerDir, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          lib: ["DOM", "ESNext"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          strict: true,
          target: "ESNext",
          types: ["node"],
        },
        include: ["consumer.ts", "consumer.cts", "src/**/*.ts"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(consumerDir, "consumer.ts"),
    `import type { DocGenerationResult, DocSchema } from "@synthfall/oxc-ts-docgen";\nimport { docgenPlugin, type DocgenPluginOptions } from "@synthfall/oxc-ts-docgen-vite";\n\nconst schema: DocSchema = { version: 1, entries: [] };\nconst generation: DocGenerationResult = { schema, dependencyRecords: [], diagnostics: [] };\nconst options: DocgenPluginOptions = {};\n\nvoid generation;\nvoid docgenPlugin(options);\n`,
  );
  writeFileSync(
    join(consumerDir, "consumer.cts"),
    `import core = require("@synthfall/oxc-ts-docgen");
import adapter = require("@synthfall/oxc-ts-docgen-vite");

const schema: core.DocSchema = { version: 1, entries: [] };
const generation: core.DocGenerationResult = { schema, dependencyRecords: [], diagnostics: [] };

void generation;
void adapter.docgenPlugin();
`,
  );
  mkdirSync(join(consumerDir, "src"));
  writeFileSync(
    join(consumerDir, "src", "types.ts"),
    `export interface ButtonProps {\n  /** ${HOSTILE_DESCRIPTION} */\n  label: string;\n}\n`,
  );
  writeFileSync(
    join(consumerDir, "src", "main.ts"),
    `import { getDocs } from "@synthfall/oxc-ts-docgen";\nimport type { ButtonProps } from "./types.js";\n\nconst docs = getDocs<ButtonProps>();\nconsole.log(JSON.stringify(docs));\n`,
  );
  writeFileSync(
    join(consumerDir, "src", "Packed.vue"),
    `<!-- <script lang="ts">getDocs<MissingProps>()</script> -->
<script lang="ts">
import { getDocs } from "@synthfall/oxc-ts-docgen";
import type { ButtonProps } from "./types";
export const schema = getDocs<ButtonProps>();
export default {};
</script>
<template><div>Packed</div></template>
`,
  );
  writeFileSync(
    join(consumerDir, "src", "vue-entry.js"),
    `import { schema } from "./Packed.vue";
console.log(JSON.stringify(schema));
`,
  );
  writeFileSync(
    join(consumerDir, "index.html"),
    `<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>\n`,
  );
};

const runPackedConsumerSmokeTests = (consumerDir) => {
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      'await import("@synthfall/oxc-ts-docgen"); await import("@synthfall/oxc-ts-docgen-vite");',
    ],
    commandOptions(consumerDir),
  );
  execFileSync(
    process.execPath,
    ["--eval", 'require("@synthfall/oxc-ts-docgen"); require("@synthfall/oxc-ts-docgen-vite");'],
    commandOptions(consumerDir),
  );
  runConsumerTool(consumerDir, join("typescript", "bin", "tsc"), ["--project", "tsconfig.json"]);
  runPnpm(["exec", "oxc-ts-docgen", "--help"], consumerDir);
  const cliOutput = runPnpm(
    ["exec", "oxc-ts-docgen", "src/types.ts", "ButtonProps", "--compact"],
    consumerDir,
  );
  if (!cliOutput.trim()) {
    throw new Error("Packed CLI produced no JSON output.");
  }
  const cliSchema = JSON.parse(cliOutput);
  if (
    cliSchema.version !== 1 ||
    cliSchema.entries?.[0]?.name !== "ButtonProps" ||
    cliSchema.entries?.[0]?.properties?.[0]?.name !== "label" ||
    cliSchema.entries?.[0]?.properties?.[0]?.description !== HOSTILE_DESCRIPTION
  ) {
    throw new Error("Packed CLI did not generate the expected ButtonProps schema.");
  }
  for (const outputMode of ["inline", "virtual"]) {
    writeFileSync(
      join(consumerDir, "vite.config.mjs"),
      `import { defineConfig } from "vite";
import { docgenPlugin } from "@synthfall/oxc-ts-docgen-vite";
export default defineConfig({ build: { modulePreload: false }, plugins: [docgenPlugin({ outputMode: "${outputMode}" })] });
`,
    );
    runConsumerTool(consumerDir, join("vite", "bin", "vite.js"), ["build"]);
    verifyPackedViteOutput(consumerDir);
  }
  writeFileSync(
    join(consumerDir, "index.html"),
    `<!doctype html><html><body><script type="module" src="/src/vue-entry.js"></script></body></html>\n`,
  );
  for (const outputMode of ["inline", "virtual"]) {
    writeFileSync(
      join(consumerDir, "vite.config.mjs"),
      `import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { docgenPlugin } from "@synthfall/oxc-ts-docgen-vite";
export default defineConfig({ build: { modulePreload: false }, plugins: [docgenPlugin({ outputMode: "${outputMode}" }), vue()] });
`,
    );
    runConsumerTool(consumerDir, join("vite", "bin", "vite.js"), ["build"]);
    verifyPackedViteOutput(consumerDir);
  }
};

const verifyPackedViteOutput = (consumerDir) => {
  const assetsDir = join(consumerDir, "dist", "assets");
  const javaScriptFiles = readdirSync(assetsDir).filter((fileName) => fileName.endsWith(".js"));
  const output = javaScriptFiles
    .map((fileName) => readFileSync(join(assetsDir, fileName), "utf-8"))
    .join("\n");

  if (output.includes("getDocs(")) {
    throw new Error("Packed Vite consumer retained a runtime getDocs() call.");
  }

  if (!output.includes("ButtonProps") || !output.includes("label")) {
    throw new Error(
      "Packed Vite consumer output does not contain the generated ButtonProps schema.",
    );
  }

  const runtimeOutput = javaScriptFiles
    .map((fileName) =>
      execFileSync(process.execPath, [join(assetsDir, fileName)], commandOptions(consumerDir)),
    )
    .join("")
    .trim();
  if (!runtimeOutput) {
    throw new Error("Packed Vite consumer produced no runtime schema output.");
  }
  const schema = JSON.parse(runtimeOutput.split(/\r?\n/).at(-1));
  if (schema.entries?.[0]?.properties?.[0]?.description !== HOSTILE_DESCRIPTION) {
    throw new Error("Packed Vite consumer did not preserve hostile documentation text at runtime.");
  }
};

const runPnpm = (args, cwd) => {
  return execFileSync(
    pnpmExecutable.command,
    [...pnpmExecutable.args, ...args],
    commandOptions(cwd),
  );
};

const runConsumerTool = (consumerDir, toolPath, args) => {
  const installedToolPath = join(consumerDir, "node_modules", toolPath);
  execFileSync(process.execPath, [installedToolPath, ...args], commandOptions(consumerDir));
};

const commandOptions = (cwd) => {
  return {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  };
};

const commandErrorMessage = (error) => {
  if (typeof error === "object" && error !== null) {
    for (const streamName of ["stderr", "stdout"]) {
      if (streamName in error && error[streamName] !== undefined) {
        const output = String(error[streamName]).trim();

        if (output) {
          return output;
        }
      }
    }
  }

  return error instanceof Error ? error.message : String(error);
};

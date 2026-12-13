import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CORE = "@synthfall/typescript-docgen";
const VITE = "@synthfall/typescript-docgen-vite";
const HOSTILE_DESCRIPTION =
  'quote " backtick ` interpolation ${value} </script> line separator end';

const pnpmPath = process.env.npm_execpath;
const pnpmExecutable = pnpmPath
  ? /\.[cm]?js$/u.test(pnpmPath)
    ? { args: [pnpmPath], command: process.execPath }
    : pnpmPath.endsWith(".cmd")
      ? { args: ["/d", "/s", "/c", pnpmPath], command: process.env.ComSpec ?? "cmd.exe" }
      : { args: [], command: pnpmPath }
  : process.platform === "win32"
    ? { args: ["/d", "/s", "/c", "pnpm"], command: process.env.ComSpec ?? "cmd.exe" }
    : { args: [], command: "pnpm" };

const readManifest = (packageRoot) =>
  JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf-8"));

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Packs the publishable packages, installs them into a temporary consumer, and checks the installed
 * CLI, declarations, `import` and `require()` of the ESM entries, and Vite builds.
 */
const checkPackedConsumer = ({ packageDirs, workspaceRoot, viteVersion }) => {
  const consumerDir = mkdtempSync(join(tmpdir(), "typescript-docgen-release-"));
  const packsDir = join(consumerDir, "packs");

  try {
    mkdirSync(packsDir);
    const packages = new Map();
    for (const packageDir of packageDirs) {
      const packageRoot = join(workspaceRoot, packageDir);
      const manifest = readManifest(packageRoot);
      runPnpm(["pack", "--pack-destination", packsDir], packageRoot);
      const slug = manifest.name.replace(/^@/, "").replaceAll("/", "-");
      packages.set(manifest.name, {
        manifest,
        tarball: join(packsDir, `${slug}-${manifest.version}.tgz`),
      });
    }
    const core = packages.get(CORE);
    const vite = packages.get(VITE);
    if (!core || !vite) {
      throw new Error("Expected both publishable package tarballs and manifests.");
    }

    writePackedConsumerFiles({
      consumerDir,
      core,
      vite,
      viteVersion,
      rootManifest: readManifest(workspaceRoot),
    });
    runPnpm(
      ["install", "--prefer-offline", "--no-frozen-lockfile", "--ignore-scripts"],
      consumerDir,
    );
    const packedVersion = readManifest(join(consumerDir, "node_modules", VITE)).dependencies?.[
      CORE
    ];
    if (packedVersion !== core.manifest.version) {
      throw new Error(
        `Packed Vite adapter must depend on ${CORE} ${core.manifest.version}, received ${String(packedVersion)}.`,
      );
    }
    runPackedConsumerSmokeTests(consumerDir);
  } catch (error) {
    throw new Error(commandErrorMessage(error));
  } finally {
    rmSync(consumerDir, { force: true, recursive: true });
  }
};

const writeJson = (filePath, value) =>
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);

const writePackedConsumerFiles = ({ consumerDir, core, vite, viteVersion, rootManifest }) => {
  writeJson(join(consumerDir, "package.json"), {
    name: "typescript-docgen-release-consumer",
    private: true,
    type: "module",
    dependencies: {
      "@types/node": vite.manifest.devDependencies["@types/node"],
      "@vitejs/plugin-vue": rootManifest.devDependencies["@vitejs/plugin-vue"],
      [CORE]: `file:${core.tarball}`,
      [VITE]: `file:${vite.tarball}`,
      typescript: core.manifest.dependencies.typescript,
      vite: viteVersion ?? vite.manifest.devDependencies.vite,
      vue: rootManifest.devDependencies.vue,
    },
  });
  writeFileSync(
    join(consumerDir, "pnpm-workspace.yaml"),
    `packages: []\n\noverrides:\n  "${CORE}": "file:${core.tarball.replaceAll("\\", "/")}"\n`,
  );
  writeJson(join(consumerDir, "tsconfig.json"), {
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
  });
  writeFileSync(
    join(consumerDir, "consumer.ts"),
    `import type { DocGenerationResult, DocSchema } from "${CORE}";
import { docgenPlugin, type DocgenPluginOptions } from "${VITE}";

const schema: DocSchema = { version: 1, entries: [] };
const generation: DocGenerationResult = { schema, dependencies: [], diagnostics: [] };
const options: DocgenPluginOptions = {};

void generation;
void docgenPlugin(options);
`,
  );
  writeFileSync(
    join(consumerDir, "consumer.cts"),
    `import core = require("${CORE}");
import adapter = require("${VITE}");

const schema: core.DocSchema = { version: 1, entries: [] };
const generation: core.DocGenerationResult = { schema, dependencies: [], diagnostics: [] };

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
    `import { getDocs } from "${CORE}";
import type { ButtonProps } from "./types.js";

const docs = getDocs<ButtonProps>();
console.log(JSON.stringify(docs));
`,
  );
  writeFileSync(
    join(consumerDir, "src", "Packed.vue"),
    `<!-- <script lang="ts">getDocs<MissingProps>()</script> -->
<script lang="ts">
import { getDocs } from "${CORE}";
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
};

const runPackedConsumerSmokeTests = (consumerDir) => {
  execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", `await import("${CORE}"); await import("${VITE}");`],
    commandOptions(consumerDir),
  );
  execFileSync(
    process.execPath,
    ["--eval", `require("${CORE}"); require("${VITE}");`],
    commandOptions(consumerDir),
  );
  runConsumerTool(consumerDir, join("typescript", "bin", "tsc"), ["--project", "tsconfig.json"]);
  runPnpm(["exec", "typescript-docgen", "--help"], consumerDir);
  const cliOutput = runPnpm(
    ["exec", "typescript-docgen", "src/types.ts", "ButtonProps", "--compact"],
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
  for (const vue of [false, true]) {
    writeFileSync(
      join(consumerDir, "index.html"),
      `<!doctype html><html><body><script type="module" src="/src/${vue ? "vue-entry.js" : "main.ts"}"></script></body></html>\n`,
    );
    for (const outputMode of ["inline", "virtual"]) {
      /* Vite loads a `.cts` config through `require`, as it does in a package without `type`. */
      const configFile = vue ? "vite.config.mjs" : "vite.config.cts";
      writeFileSync(
        join(consumerDir, configFile),
        `import { defineConfig } from "vite";
${vue ? 'import vue from "@vitejs/plugin-vue";\n' : ""}import { docgenPlugin } from "${VITE}";
export default defineConfig({ build: { modulePreload: false }, plugins: [docgenPlugin({ outputMode: "${outputMode}" })${vue ? ", vue()" : ""}] });
`,
      );
      runConsumerTool(consumerDir, join("vite", "bin", "vite.js"), [
        "build",
        "--config",
        configFile,
      ]);
      verifyPackedViteOutput(consumerDir);
    }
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

const runPnpm = (args, cwd) =>
  execFileSync(pnpmExecutable.command, [...pnpmExecutable.args, ...args], commandOptions(cwd));

const runConsumerTool = (consumerDir, toolPath, args) =>
  execFileSync(
    process.execPath,
    [join(consumerDir, "node_modules", toolPath), ...args],
    commandOptions(consumerDir),
  );

const commandOptions = (cwd) => ({ cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * Prefers the failed command's captured output over the generic exit-status message.
 */
const commandErrorMessage = (error) => {
  for (const streamName of ["stderr", "stdout"]) {
    const output = String(error?.[streamName] ?? "").trim();
    if (output) {
      return output;
    }
  }
  return errorMessage(error);
};

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const failures = [];

const checkPackage = (packageDir, manifest) => {
  const packageName = manifest.name ?? packageDir;
  if (
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 1 ||
    manifest.files[0] !== "dist"
  ) {
    failures.push(
      `${packageName} must publish only the generated dist directory through package.json files field.`,
    );
  }

  if (manifest.name !== CORE) {
    return;
  }
  const source = readFileSync(join(workspaceRoot, packageDir, manifest.types), "utf-8");
  if (/\bTypeScript\.\w|from "typescript"/.test(source)) {
    failures.push(
      `${packageName} declaration ${manifest.types} exposes internal TypeScript types.`,
    );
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

import { describe, expect, it, vi } from "vitest";

import { runCli } from "../../src/cli";
import { TypeResolver } from "../../src/resolver";
import { writeProject } from "../support/project.test-utils";

const createIO = (cwd: string) => {
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    io: {
      cwd,
      stdout: {
        log: (message: string) => {
          return stdout.push(message);
        },
      },
      stderr: {
        error: (message: string) => {
          return stderr.push(message);
        },
      },
    },
    stdout,
    stderr,
  };
};

const writeCliProject = () => {
  return writeProject({
    "button.ts": "export interface ButtonProps { label: string }\n",
    "broken.ts": "export interface BrokenProps { label: }\n",
    "src/button.ts": [
      "export interface ButtonProps {",
      "  /** Public label. */",
      "  label: string",
      "  internal: boolean",
      "}",
    ].join("\n"),
    "docgen.config.json": JSON.stringify({ skipPropsWithName: ["internal"] }),
    "invalid-preset.json": JSON.stringify({ presets: ["vue"] }),
  });
};

const propertyNames = (output: string): string[] => {
  return JSON.parse(output).entries[0].properties.map((prop: { name: string }) => prop.name);
};

describe("[CLI] typescript-docgen", () => {
  it("Can be imported by a stdin entry without treating '-' as a file", async () => {
    const argv = process.argv;

    try {
      process.argv = [process.execPath, "-"];
      vi.resetModules();
      await expect(import("../../src/cli")).resolves.toHaveProperty("runCli", expect.any(Function));
    } finally {
      process.argv = argv;
    }
  });

  it.each([
    {
      name: "successful generation",
      args: ["button.ts", "ButtonProps"],
      code: 0,
      disposals: 1,
    },
    {
      name: "unresolved type",
      args: ["button.ts", "MissingProps"],
      code: 2,
      disposals: 1,
    },
    {
      name: "diagnostic failure",
      args: ["button.ts", "ButtonProps", "--tsconfig", "missing.json", "--fail-on-diagnostics"],
      code: 2,
      disposals: 1,
    },
    {
      name: "parse failure",
      args: ["broken.ts", "BrokenProps"],
      code: 1,
      disposals: 1,
    },
    {
      name: "missing file",
      args: ["missing.ts", "MissingProps"],
      code: 1,
      disposals: 1,
    },
    {
      name: "help",
      args: ["--help"],
      code: 0,
      disposals: 0,
    },
    {
      name: "invalid arguments",
      args: ["button.ts"],
      code: 1,
      disposals: 0,
    },
  ])("Disposes CLI-owned resolvers for $name", ({ args, code, disposals }) => {
    const root = writeCliProject();
    const dispose = vi.spyOn(TypeResolver.prototype, "dispose");

    try {
      expect(runCli(args, createIO(root).io)).toBe(code);
      expect(dispose).toHaveBeenCalledTimes(disposals);
    } finally {
      dispose.mockRestore();
    }
  });

  it.each([
    {
      args: ["src/button.ts", "ButtonProps"],
      properties: ["label", "internal"],
    },
    {
      args: ["src/button.ts", "ButtonProps", "--config", "docgen.config.json"],
      properties: ["label"],
    },
    {
      args: ["--compact", "src/button.ts", "ButtonProps"],
      properties: ["label", "internal"],
    },
  ])("Prints the schema for $args", ({ args, properties }) => {
    const { io, stdout, stderr } = createIO(writeCliProject());

    expect(runCli(args, io)).toBe(0);
    expect(stderr).toEqual([]);
    expect(propertyNames(stdout[0])).toEqual(properties);
  });

  it.each([
    {
      args: ["button.ts", "MissingProps"],
      code: 2,
      error: "unresolved-type",
    },
    {
      args: ["broken.ts", "BrokenProps"],
      code: 1,
      error: "parse-failure",
    },
    {
      args: ["button.ts", "ButtonProps", "--tsconfig", "missing.json", "--fail-on-diagnostics"],
      code: 2,
      error: "resolver-diagnostics",
      message: "tsconfig-not-found",
    },
    {
      args: ["button.ts", "ButtonProps", "--config", "invalid-preset.json"],
      code: 1,
      error: "invalid-configuration",
      message: 'Invalid docgen config preset "vue"',
    },
    {
      args: ["button.ts", "ButtonProps", "--config", "missing.json"],
      code: 1,
      error: "invalid-configuration",
      message: "Config file does not exist",
    },
    {
      args: ["button.ts"],
      code: 1,
      error: "invalid-arguments",
    },
    {
      args: ["button.ts", "ButtonProps", "extra"],
      code: 1,
      error: "invalid-arguments",
    },
    {
      args: ["button.ts", "ButtonProps", "--unknown"],
      code: 1,
      error: "invalid-arguments",
      message: "--unknown",
    },
    {
      args: ["button.ts", "ButtonProps", "--include=src/**/*.ts"],
      code: 1,
      error: "invalid-arguments",
      message: "--include",
    },
    {
      args: ["button.ts", "ButtonProps", "--max-depth=abc"],
      code: 1,
      error: "invalid-arguments",
      message: "--max-depth",
    },
    {
      args: ["button.ts", "ButtonProps", "--external-types=all"],
      code: 1,
      error: "invalid-arguments",
      message: "--external-types",
    },
  ])("Reports [$error] for $args", ({ args, code, error, message }) => {
    const { io, stderr } = createIO(writeCliProject());

    expect(runCli(args, io)).toBe(code);
    expect(stderr.join("\n")).toContain(`Error [${error}]`);
    expect(stderr.join("\n")).toContain(message ?? "");
  });

  it("Resolves tsconfig paths in JSON config files from the config file directory", () => {
    const root = writeProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@shared/*": ["src/shared/*"] },
        },
      }),
      "config/docgen.config.json": JSON.stringify({ tsconfig: "../tsconfig.json" }),
      "src/shared/base.ts": "export interface BaseProps { base: string }\n",
      "src/button.ts": [
        "import type { BaseProps } from '@shared/base'",
        "export interface ButtonProps extends BaseProps { label: string }",
      ].join("\n"),
    });
    const { io, stdout, stderr } = createIO(root);

    expect(
      runCli(["src/button.ts", "ButtonProps", "--config", "config/docgen.config.json"], io),
    ).toBe(0);
    expect(stderr).toEqual([]);
    expect(propertyNames(stdout[0])).toEqual(["base", "label"]);
  });
});

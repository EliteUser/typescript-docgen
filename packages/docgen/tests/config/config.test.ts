import { describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/config";

describe("[Config] resolveConfig", () => {
  it("Rejects invalid option values consistently", () => {
    expect(() => resolveConfig({ maxDepth: -1 })).toThrow('Invalid docgen config maxDepth "-1"');
    expect(() => resolveConfig({ externalTypes: "expand" as unknown as "reference" })).toThrow(
      'Invalid docgen config externalTypes "expand"',
    );
    expect(() => resolveConfig({ ignoreTypes: ["Foo", 1] as unknown as string[] })).toThrow(
      "Invalid docgen config ignoreTypes. Expected an array of strings.",
    );
    expect(() => resolveConfig({ skipPropsWithoutDoc: "yes" as unknown as boolean })).toThrow(
      "Invalid docgen config skipPropsWithoutDoc. Expected a boolean.",
    );
    expect(() => resolveConfig({ tags: { default: "text" } as never })).toThrow(
      "Invalid docgen config tags.default. Expected a function.",
    );
  });

  it.each([[[""]], [["", "garbage"]], [["typescript", ""]]])(
    "Rejects an empty preset name in %j",
    (presets) => {
      expect(() => resolveConfig({ presets: presets as unknown as ["typescript"] })).toThrow(
        'Invalid docgen config preset ""',
      );
    },
  );

  it("Disables presets with an empty list", () => {
    expect(resolveConfig({ presets: [] }).presets).toEqual([]);
  });

  it("Keeps valid option normalization intact", () => {
    const config = resolveConfig({
      maxDepth: 5,
      externalTypes: "resolve",
      skipPropsWithName: ["internal"],
      tags: {
        default: (value) => {
          return value.trim();
        },
      },
    });

    expect(config.maxDepth).toBe(5);
    expect(config.externalTypes).toBe("resolve");
    expect(config.skipPropsWithName).toEqual(["internal"]);
    expect(config.tags.default(" value ")).toBe("value");
  });
});

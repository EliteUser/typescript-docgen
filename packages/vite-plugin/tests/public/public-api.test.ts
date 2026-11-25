import { describe, expect, it } from "vitest";

import * as vitePlugin from "../../src/index";

describe("[API] Public surface", () => {
  it("Exports only the user-facing plugin entrypoint", () => {
    expect(Object.keys(vitePlugin).sort()).toEqual(["docgenPlugin"]);
  });
});

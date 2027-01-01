import { describe, expect, test } from "nsh/test";

import {
  parseOpenProjectPathFromArgs,
  parseOpenProjectPathFromFiles,
  PendingOpenProjectStore,
} from "./open-project";

describe("desktop open-project routing", () => {
  const dirs = new Set(["/repos/alpha", "/repos/beta"]);
  const checkDirectory = (path: string) => dirs.has(path);

  test("parses positional and --open-project directories while ignoring launcher flags", () => {
    expect(
      parseOpenProjectPathFromArgs(["-psn_0_123", "--no-sandbox", "/repos/alpha"], checkDirectory),
    ).toBe("/repos/alpha");
    expect(
      parseOpenProjectPathFromArgs(["--open-project", "/repos/beta"], checkDirectory),
    ).toBe("/repos/beta");
    expect(parseOpenProjectPathFromArgs(["relative/dir"], checkDirectory)).toBe(null);
    expect(parseOpenProjectPathFromArgs(["/not/a/dir"], checkDirectory)).toBe(null);
    expect(parseOpenProjectPathFromArgs(["--open-project", "/not/a/dir"], checkDirectory)).toBe(
      null,
    );
  });

  test("extracts valid directories from openFiles events", () => {
    expect(
      parseOpenProjectPathFromFiles(["/file.txt", "/repos/beta", "/repos/alpha"], checkDirectory),
    ).toBe("/repos/beta");
    expect(parseOpenProjectPathFromFiles(["/file.txt"], checkDirectory)).toBe(null);
  });

  test("PendingOpenProjectStore normalizes, takes once, and deletes entries", () => {
    const store = new PendingOpenProjectStore();
    store.set("main", "  /repos/alpha  ");
    expect(store.take("main")).toBe("/repos/alpha");
    expect(store.take("main")).toBe(null);

    store.set("main", "   ");
    expect(store.take("main")).toBe(null);

    store.set("secondary", "/repos/beta");
    store.delete("secondary");
    expect(store.take("secondary")).toBe(null);
  });
});

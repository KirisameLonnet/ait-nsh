import { expect, test } from "nsh/test";

import { fileIconSvg } from "./file-type-icons";

test("a file's drawing follows its extension, whatever the case", () => {
  expect(fileIconSvg("README.MD")).toBe(fileIconSvg("notes.md"));
  expect(fileIconSvg("App.tsx")).not.toBe(fileIconSvg("app.ts"));
  expect(fileIconSvg("Cargo.lock")).not.toBe(fileIconSvg("Cargo.toml"));
});

test("an unknown type is a plain sheet", () => {
  for (const name of ["LICENSE", ".gitignore", "thing.qqq", "trailing."]) {
    expect(fileIconSvg(name)).toBe(fileIconSvg("plain"));
  }
});

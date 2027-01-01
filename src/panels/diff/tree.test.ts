import { expect, test } from "nsh/test";

import { buildChangeTree } from "./ChangedFilesTree";

test("discarding a rename covers both of its paths", () => {
  const [folder] = buildChangeTree([
    { path: "src/b.ts", oldPath: "src/a.ts", status: "renamed", additions: 0, deletions: 0 },
  ]);
  expect(folder.path).toBe("src");
  expect(folder.paths).toEqual(["src/a.ts", "src/b.ts"]);
  expect(folder.children[0].paths).toEqual(["src/a.ts", "src/b.ts"]);
});

import { expect, test } from "nsh/test";

import { annotationLine, contextLines, locateLine, parsePatch } from "./patch";

const PATCH = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 export { a, b };
diff --git a/README.md b/README.md
new file mode 100644
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Title
+Hello
`;

test("annotation lines count across the files of a patch", () => {
  const files = parsePatch(PATCH);
  expect(files.map((file) => file.path)).toEqual(["src/app.ts", "README.md"]);
  expect(annotationLine(files, "src/app.ts", "new", 2)).toBe(1);
  expect(annotationLine(files, "README.md", "new", 2)).toBe(4);
  expect(locateLine(files, "new", 4)).toEqual({ path: "README.md", number: 2 });
  expect(locateLine(files, "old", 1)).toEqual({ path: "src/app.ts", number: 2 });
});

test("a line the patch does not show has no annotation", () => {
  const files = parsePatch(PATCH);
  expect(annotationLine(files, "src/app.ts", "new", 40)).toBe(undefined);
  expect(locateLine(files, "old", 3)).toBe(undefined);
});

test("context keeps the diff prefixes around the commented line", () => {
  expect(contextLines(parsePatch(PATCH), "src/app.ts", "new", 2, 1)).toEqual([
    "-const b = 2;",
    "+const b = 3;",
    " export { a, b };",
  ]);
});

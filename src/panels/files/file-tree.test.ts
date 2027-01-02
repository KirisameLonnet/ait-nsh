import { expect, open, test } from "nsh/test";

test("rows stop at the header, and the first one is not under it", async () => {
  const app = await open("../../../scripts/shots/showcase.fixture.tsx", {
    width: 420,
    height: 300,
    storage: { "shots.scene": "files" },
  });
  await app.waitFor("id:scene-files");
  await app.waitFor("text:nsh.json");
  const refresh = app.layout("label:Refresh")!;
  const list = app.layout("id:file-tree-list")!;
  const first = app.layout("text:docs")!;
  expect(refresh.y + refresh.height <= list.y).toBe(true);
  expect(first.y >= list.y + 8).toBe(true);
  app.dispose();
});

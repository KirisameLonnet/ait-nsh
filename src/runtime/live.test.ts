import { describe, expect, open, test } from "nsh/test";

describe("live agents", () => {
  test("one listener while the reader lives, none after it left", async () => {
    const app = await open("live.fixture.tsx");
    await app.waitFor("opened 1 stopped 0 disposed 0");
    // A computation that runs again must not reopen.
    await app.press("label:Rerun");
    await app.waitFor("rows 1 run 1");
    expect(app.texts()).toContain("opened 1 stopped 0 disposed 0");
    // Another agent leaving says nothing about this one, which may not be listed yet.
    await app.press("label:Other left");
    await app.press("label:Rerun");
    await app.waitFor("rows 1 run 2");
    expect(app.texts()).toContain("opened 1 stopped 0 disposed 0");
    await app.press("label:Hide");
    await app.waitFor("opened 1 stopped 1 disposed 1");
    app.dispose();
  });
});

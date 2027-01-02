import { describe, expect, open, test } from "nsh/test";

import { containsUnsafeMermaidSource } from "../../stream/mermaid-source";
import { linksIn, newTerminalRequest, selectionAfter } from "./logic";

const OPEN = { width: 800, height: 900, platform: "linux" } as const;

describe("terminal panel logic", () => {
  test("tells a New terminal target from a terminal's id", () => {
    expect(newTerminalRequest("1767225600000")).toEqual({ profileId: undefined });
    expect(newTerminalRequest("my-shell-1767225600000")).toEqual({ profileId: "my-shell" });
    expect(newTerminalRequest("main")).toBeUndefined();
    expect(newTerminalRequest("0b0f3c1e-9d0a-4a53-9a57-123456789012")).toBeUndefined();
  });

  test("keeps the selection, or takes the neighbor of an ended terminal", () => {
    const known = new Set(["a", "b", "c"]);
    expect(selectionAfter("b", ["a", "b", "c"], ["a", "b", "c"], known)).toBe("b");
    expect(selectionAfter("b", ["a", "b", "c"], ["a", "c"], known)).toBe("c");
    expect(selectionAfter("c", ["a", "b", "c"], ["a", "b"], known)).toBe("b");
    expect(selectionAfter("a", ["a"], [], known)).toBeUndefined();
    // Created, not listed yet.
    expect(selectionAfter("new", ["a"], ["a"], known)).toBe("new");
  });

  test("finds links, newest first, without the punctuation around them", () => {
    expect(linksIn("see https://a.example/x, then (http://b.example) and https://a.example/x.")).toEqual([
      "https://a.example/x",
      "http://b.example",
    ]);
  });

  test("rejects the sources the original client rejects", () => {
    expect(containsUnsafeMermaidSource("flowchart LR\n A-->B<br/>")).toBe(false);
    expect(containsUnsafeMermaidSource('A@{ img: "u" }')).toBe(true);
    expect(containsUnsafeMermaidSource("style A fill:url(x)")).toBe(true);
    expect(containsUnsafeMermaidSource("A[\\x3cimg src=x>]")).toBe(true);
  });
});

describe("terminal panel", () => {
  test("renders a single terminal directly without a nested inner tab strip", async () => {
    const app = await open("panel.fixture.tsx", OPEN);
    await app.waitFor("label:Terminal");
    // No second layer of terminal tabs or top toolbar inside the panel.
    expect(app.shows("label:Show Terminal 1")).toBe(false);
    expect(app.shows("label:New terminal")).toBe(false);
    expect(app.shows("label:Terminal actions")).toBe(false);
    app.dispose();
  });
});

describe("a tab of one terminal", () => {
  const tab = () => open("terminal-tab.fixture.tsx", OPEN);

  test("closes when its terminal is gone, and never shows another one", async () => {
    const app = await tab();
    await app.press("open ended");
    // Until the list arrives it is still that terminal's, so closing it asks.
    await app.waitFor("text:shown ended");
    await app.press("list arrives");
    await app.waitFor("text:closed ended");
    expect(app.shows("text:shown script")).toBe(false);
    app.dispose();
  });

  test("shows its own terminal once listed", async () => {
    const app = await tab();
    await app.press("open script");
    await app.press("list arrives");
    await app.waitFor("text:shown script");
    expect(app.shows("text:closed script")).toBe(false);
    app.dispose();
  });

  test("whose shell could not start takes over no other", async () => {
    const app = await tab();
    await app.press("open new");
    await app.press("list arrives");
    await app.waitFor("No shell");
    await app.press("list arrives");
    expect(app.shows("text:shown none")).toBe(true);
    app.dispose();
  });

  test("swaps its timestamp request id for the created real terminal id in place", async () => {
    const app = await tab();
    try {
      await app.press("open created");
      await app.press("list arrives");
      await app.waitFor("text:panel created-real-1");
      expect(app.shows("text:closed created-real-1")).toBe(false);
      // Once the host listed it, if it exits while unmounted (workspace switch/reconnect), remounting closes the dead tab.
      await app.press("list with created arrives");
      await app.press("unmount tab");
      await app.press("remount tab");
      await app.press("list arrives");
      await app.waitFor("text:closed created-real-1");
    } finally {
      app.dispose();
    }
  });
});

describe("a tab of one terminal", () => {
  const tab = () => open("terminal-tab.fixture.tsx", OPEN);

  test("closes when its terminal is gone, and never shows another one", async () => {
    const app = await tab();
    await app.press("open ended");
    // Until the list arrives it is still that terminal's, so closing it asks.
    await app.waitFor("text:shown ended");
    await app.press("list arrives");
    await app.waitFor("text:closed ended");
    expect(app.shows("text:shown script")).toBe(false);
    app.dispose();
  });

  test("shows its own terminal once listed", async () => {
    const app = await tab();
    await app.press("open script");
    await app.press("list arrives");
    await app.waitFor("text:shown script");
    expect(app.shows("text:closed script")).toBe(false);
    app.dispose();
  });

  test("whose shell could not start takes over no other", async () => {
    const app = await tab();
    await app.press("open new");
    await app.press("list arrives");
    await app.waitFor("No shell");
    await app.press("list arrives");
    expect(app.shows("text:shown none")).toBe(true);
    app.dispose();
  });
});

describe("mermaid block", () => {
  const drawing = "label:Mermaid diagram";

  test("draws, keeps the drawing while the source grows and shows the source of a broken one", async () => {
    const app = await open("panel.fixture.tsx", OPEN);
    await app.press("text:diagram");
    await app.waitFor(drawing, { timeout: 30_000 });
    await app.press("text:unfinished");
    await app.waitFor(drawing);
    await app.press("text:broken");
    await app.waitUntil(() => !app.shows(drawing), { timeout: 30_000 });
    expect(app.texts().join("\n")).toContain("B-->");
    app.dispose();
  });

  test("never draws an unsafe source", async () => {
    const app = await open("panel.fixture.tsx", OPEN);
    await app.press("text:unsafe");
    await app.waitUntil(() => app.texts().join("\n").includes("img:"));
    expect(app.shows(drawing)).toBe(false);
    app.dispose();
  });
});

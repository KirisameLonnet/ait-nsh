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
  test("opens a shell for an empty dock, adds and closes terminals", async () => {
    const app = await open("panel.fixture.tsx", OPEN);
    await app.waitFor("label:Show Terminal 1");
    await app.press("label:New terminal");
    await app.waitFor("label:Show Terminal 2");
    await app.waitFor("label:Terminal");
    app.onDialog(() => "Close");
    await app.press("label:Close Terminal 2");
    await app.waitUntil(() => !app.shows("label:Show Terminal 2"));
    expect(app.shows("label:Show Terminal 1")).toBe(true);
    expect(app.dialogs()[0]).toMatchObject({ title: "Close terminal?" });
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

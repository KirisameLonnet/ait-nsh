import { describe, expect, open, test } from "nsh/test";

import type { StreamItem } from "@/contracts";

import {
  extractRowCopyText,
  resolveCrossRowSelection,
  type StreamSelectionRowContext,
} from "./stream-selection";
import { computeTurnStates, groupStreamItemsToRows } from "./work-details";

const OPEN = { width: 900, height: 640, platform: "linux" } as const;
const LIST = "id:agent-timeline";

function makeContext(items: readonly StreamItem[]): StreamSelectionRowContext {
  return {
    detailLevel: "standard",
    autoExpandReasoning: false,
    turnStates: computeTurnStates(items, { agentStatus: "idle" }),
  };
}

describe("stream-selection copy formatting", () => {
  test("joins paragraphs with blank lines, keeps Markdown lists/code/tables, includes tool titles, excludes chrome", () => {
    const items: StreamItem[] = [
      {
        id: "u1",
        turnId: "t1",
        kind: "user_message",
        createdAt: Date.UTC(2026, 4, 14, 10, 15, 0),
        text: "Check the script.",
      },
      {
        id: "tool1",
        turnId: "t1",
        kind: "tool_call",
        source: "agent",
        createdAt: Date.UTC(2026, 4, 14, 10, 15, 1),
        toolName: "edit",
        status: "done",
        durationMs: 1200,
        detail: { kind: "edit", path: "src/build.ts" },
      },
      {
        id: "a1",
        turnId: "t1",
        kind: "assistant_message",
        createdAt: Date.UTC(2026, 4, 14, 10, 15, 2),
        completedAt: Date.UTC(2026, 4, 14, 10, 15, 5),
        elapsedMs: 3200,
        streaming: false,
        markdown: [
          "Summary paragraph.",
          "",
          "- item one",
          "- item two",
          "",
          "```ts",
          "const n = 1;",
          "```",
          "",
          "| A | B |",
          "| --- | --- |",
          "| 1 | 2 |",
        ].join("\n"),
      },
    ];

    const rows = groupStreamItemsToRows(items);
    const ctx = makeContext(items);
    const resolved = resolveCrossRowSelection(
      rows,
      ctx,
      {
        anchor: { key: rows[0]!.id, offset: 0 },
        focus: { key: rows[rows.length - 1]!.id, offset: 10_000 },
      },
      "",
    );

    expect(resolved.spansMultipleRows).toBe(true);
    expect(resolved.backward).toBe(false);
    expect(resolved.text).toBe(
      [
        "Check the script.",
        "Edited 1 file",
        "Summary paragraph.",
        "- item one\n- item two",
        "```ts\nconst n = 1;\n```",
        "| A | B |\n| --- | --- |\n| 1 | 2 |",
      ].join("\n\n"),
    );
    expect(resolved.text).not.toContain("Worked for");
    expect(resolved.text).not.toContain("1.2s");
    expect(resolved.text).not.toContain("Copy code");

    // In verbose mode, individual dense tool titles are included without durations.
    const verboseResolved = resolveCrossRowSelection(
      rows,
      { ...ctx, detailLevel: "verbose" },
      {
        anchor: { key: rows[0]!.id, offset: 0 },
        focus: { key: rows[rows.length - 1]!.id, offset: 10_000 },
      },
      "",
    );
    expect(verboseResolved.text).toContain("Edited build.ts");
    expect(verboseResolved.text).not.toContain("1.2s");
  });

  test("resolves backward selection across 500 rows in reading order", () => {
    const items: StreamItem[] = Array.from({ length: 500 }, (_, i) => ({
      id: `m-${i}`,
      turnId: `t-${i}`,
      kind: "user_message",
      createdAt: i,
      text: `Message line ${i}.`,
    }));
    const rows = groupStreamItemsToRows(items);
    const ctx = makeContext(items);

    const resolved = resolveCrossRowSelection(
      rows,
      ctx,
      {
        anchor: { key: rows[499]!.id, offset: 100 },
        focus: { key: rows[0]!.id, offset: 0 },
      },
      "",
    );

    expect(resolved.backward).toBe(true);
    expect(resolved.text.split("\n\n")).toHaveLength(500);
    expect(resolved.text.startsWith("Message line 0.")).toBe(true);
    expect(resolved.text.endsWith("Message line 499.")).toBe(true);
    expect(extractRowCopyText(rows[250]!, ctx)).toBe("Message line 250.");
  });
});

describe("cross-message selection in AgentStreamView", () => {
  test("drags across user message, tool row, assistant markdown/list/code/table, copies clean Markdown, and quotes full text", async () => {
    const app = await open("./select-across.fixture.tsx", OPEN);
    await app.waitFor("text:Final closing answer paragraph ready to ship.");
    // Scroll to the top so row 0 is visible.
    await app.wheel(LIST, { x: 0, y: -2000 });
    await app.waitFor("text:Please check the build script and summarize the steps.");

    // Drag across user -> tool -> assistant (prose, list, code, table) -> next user -> next assistant.
    await app.drag(
      "text:Please check the build script and summarize the steps.",
      "text:Final closing answer paragraph ready to ship.",
    );

    // Floating Quote / Copy bar should appear after drag ends.
    await app.waitFor("id:selection-action-bar");
    expect(app.shows("label:Quote selected text")).toBe(true);
    expect(app.shows("label:Copy selected text")).toBe(true);

    // Press Mod+C and verify Markdown-formatted cross-message copy without chrome.
    await app.keyboard.press("mod+c");
    const copied = app.clipboard() ?? "";
    expect(copied).toContain("Edited 1 file");
    expect(copied).toContain("First summary paragraph explaining the fix.");
    expect(copied).toContain("- Step alpha item\n- Step beta item");
    expect(copied).toContain("```ts\nconst target = 42;\nexport const ready = target > 0;\n```");
    expect(copied).toContain("| Stage | Status |\n| --- | --- |\n| Lint | Pass |\n| Test | Pass |");
    expect(copied).toContain("Great, what comes after that?");
    expect(copied).not.toContain("Worked for");
    expect(copied).not.toContain("Copy code");
    expect(copied).not.toContain("1.2s");
    expect(copied).not.toContain("10:15");
    expect(copied).not.toContain("10:16");

    // Quote puts the full cross-message selection into the composer quote attachment.
    await app.press("label:Quote selected text");
    await app.waitFor("Added quote to prompt");
    const quoted = app.texts("id:quoted-log")[0] ?? "";
    expect(quoted).toContain("<quoted-text>");
    expect(quoted).toContain("Edited 1 file");
    expect(quoted).toContain("Great, what comes after that?");
    expect(quoted).toContain("</quoted-text>");
    app.dispose();
  });

  test("extends selection across 500 virtualized rows and copies the complete text including unmounted rows", async () => {
    const app = await open("./select-across.fixture.tsx", {
      ...OPEN,
      storage: { "selectAcross.mode": "long" },
    });
    await app.waitFor("text:Assistant reply 497 with detail.");

    // Scroll to the very top to anchor at row 0.
    for (let i = 0; i < 6; i++) {
      await app.wheel(LIST, { x: 0, y: -20000 });
    }
    await app.waitFor("text:User prompt line 0.");

    // Start selection across row 0 -> row 2 so anchor is pinned at row 0.
    await app.drag("text:User prompt line 0.", "text:Assistant reply 2 with detail.");
    await app.waitFor("id:selection-action-bar");

    // Scroll all the way to the bottom (unmounting hundreds of middle rows).
    for (let i = 0; i < 6; i++) {
      await app.wheel(LIST, { x: 0, y: 20000 });
    }
    await app.waitFor("text:User prompt line 498.");

    // Shift+click at the end of row 498 to extend the selection across all ~500 rows.
    await app.keyboard.down("shift");
    await app.drag("text:User prompt line 498.", { x: 200, y: 0 });
    await app.keyboard.up("shift");

    // Copy via Mod+C and verify the full clipboard contains unmounted middle rows.
    await app.keyboard.press("mod+c");
    const clip = app.clipboard() ?? "";
    expect(clip).toContain("Read 1 file");
    expect(clip).toContain("Assistant reply 2 with detail.");
    expect(clip).toContain("User prompt line 150.");
    expect(clip).toContain("Assistant reply 251 with detail.");
    expect(clip).toContain("Assistant reply 350 with detail.");
    expect(clip).toContain("Assistant reply 497 with detail.");
    expect(clip).toContain("User prompt line 498.");
    expect(clip).not.toContain("Worked for");
    expect(clip).not.toContain("420ms");

    // Every middle row between 2 and 498 must be present in exact order.
    const idx2 = clip.indexOf("Assistant reply 2 with detail.");
    const idx150 = clip.indexOf("User prompt line 150.");
    const idx251 = clip.indexOf("Assistant reply 251 with detail.");
    const idx350 = clip.indexOf("Assistant reply 350 with detail.");
    const idx497 = clip.indexOf("Assistant reply 497 with detail.");
    const idx498 = clip.indexOf("User prompt line 498.");
    expect(idx2).toBeGreaterThanOrEqual(0);
    expect(idx150).toBeGreaterThan(idx2);
    expect(idx251).toBeGreaterThan(idx150);
    expect(idx350).toBeGreaterThan(idx251);
    expect(idx497).toBeGreaterThan(idx350);
    expect(idx498).toBeGreaterThan(idx497);
    app.dispose();
  });

  test("preserves selection and viewport position while streaming output grows", async () => {
    const app = await open("./select-across.fixture.tsx", {
      ...OPEN,
      clock: {},
      storage: { "selectAcross.mode": "streaming" },
    });
    await app.waitFor("text:Opening stable paragraph that stays highlighted.");

    // Case A: Select across completed turn (su0 -> sa0) while sa1 streams new chunks.
    await app.drag(
      "text:Completed user prompt before streaming.",
      "text:Completed assistant answer that must keep selection.",
    );
    await app.waitFor("id:selection-action-bar");
    await app.keyboard.press("mod+c");
    const beforeCopyA = app.clipboard() ?? "";
    expect(beforeCopyA).toContain("Completed assistant answer");
    const anchorYBeforeA = app.layout("text:Completed user prompt before streaming.")!.y;

    await app.clock!.runFor(600);
    await app.waitFor("text:Streamed chunk 1 arriving cleanly.");
    expect(app.shows("id:selection-action-bar")).toBe(true);
    expect(app.layout("text:Completed user prompt before streaming.")!.y).toBe(anchorYBeforeA);
    await app.keyboard.press("mod+c");
    expect(app.clipboard()).toBe(beforeCopyA);

    // Case B: Select directly into the actively streaming reply (su1 -> sa1) while more chunks and
    // a new row arrive; selection stays intact and flushes buffered chunks once cleared.
    await app.keyboard.press("escape");
    await app.waitFor("id:selection-action-bar", { state: "gone" });
    await app.drag(
      "text:Explain streaming selection stability.",
      "text:Opening stable paragraph that stays highlighted.",
    );
    await app.waitFor("id:selection-action-bar");
    await app.keyboard.press("mod+c");
    const beforeCopyB = app.clipboard() ?? "";
    expect(beforeCopyB).toContain("Opening stable paragraph");
    const anchorYBeforeB = app.layout("text:Explain streaming selection stability.")!.y;

    await app.clock!.runFor(3_000);
    await app.waitFor("text:Appended streaming reply 7.");
    expect(app.shows("id:selection-action-bar")).toBe(true);
    expect(app.layout("text:Explain streaming selection stability.")!.y).toBe(anchorYBeforeB);

    await app.keyboard.press("mod+c");
    expect(app.clipboard()).toBe(beforeCopyB);

    // Clearing selection (Escape) flushes the buffered streaming chunks immediately.
    await app.keyboard.press("escape");
    await app.waitFor("text:Streamed chunk 6 arriving cleanly.");
    app.dispose();
  });
});

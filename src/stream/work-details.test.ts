import { describe, expect, test } from "nsh/test";

import {
  DEFAULT_WORK_DETAIL_LEVEL,
  normalizeWorkDetailLevel,
  WORK_DETAIL_LEVELS,
  type StreamItem,
  type WorkDetailLevel,
} from "@/contracts";
import { createClientState } from "@/runtime/client-state";

import {
  clearSessionWorkDetailOverrides,
  computeTurnStates,
  createWorkDetailExpansionStore,
  effectiveAutoExpandReasoning,
  extractReasoningFirstLine,
  groupStreamItemsToRows,
  isAlwaysVisibleTool,
  projectWorkGroup,
  resolveEffectiveWorkDetailLevel,
  sessionWorkDetailOverride,
  setSessionWorkDetailOverride,
  summarizeToolCallsOverview,
  turnStateFor,
  type ProcessStreamItem,
  type ThoughtStreamItem,
  type ToolCallStreamItem,
} from "./work-details";

const mkThought = (
  id: string,
  turnId: string,
  text: string,
  opts?: { streaming?: boolean; elapsedMs?: number },
): ThoughtStreamItem => ({
  id,
  turnId,
  createdAt: 1000,
  kind: "thought",
  text,
  streaming: opts?.streaming ?? false,
  elapsedMs: opts?.elapsedMs,
});

const mkTool = (
  id: string,
  turnId: string,
  detail: ToolCallStreamItem["detail"],
  opts?: {
    toolName?: string;
    status?: ToolCallStreamItem["status"];
    durationMs?: number;
    summary?: string;
  },
): ToolCallStreamItem => ({
  id,
  turnId,
  createdAt: 1000,
  kind: "tool_call",
  source: "agent",
  toolName: opts?.toolName ?? detail.kind,
  summary: opts?.summary,
  status: opts?.status ?? "done",
  durationMs: opts?.durationMs,
  detail,
});

describe("work details migration & storage", () => {
  test("migrates legacy overview/detailed values and falls back on invalid inputs", () => {
    expect(normalizeWorkDetailLevel("overview")).toBe("standard");
    expect(normalizeWorkDetailLevel("detailed")).toBe("detailed");
    expect(normalizeWorkDetailLevel("compact")).toBe("compact");
    expect(normalizeWorkDetailLevel("standard")).toBe("standard");
    expect(normalizeWorkDetailLevel("verbose")).toBe("verbose");
    expect(normalizeWorkDetailLevel("unknown")).toBe(DEFAULT_WORK_DETAIL_LEVEL);
    expect(normalizeWorkDetailLevel("")).toBe("standard");
    expect(normalizeWorkDetailLevel(null)).toBe("standard");
    expect(normalizeWorkDetailLevel(undefined)).toBe("standard");
    expect(normalizeWorkDetailLevel(42)).toBe("standard");
  });

  test("client-state restores legacy overview as standard and invalid values as default", async () => {
    const makeStorage = (initial: Record<string, string>) => {
      const data = new Map(Object.entries(initial));
      return {
        data,
        getItem: async (key: string) => data.get(key) ?? null,
        setItem: async (key: string, value: string) => void data.set(key, value),
      };
    };

    const legacyOverview = makeStorage({
      "ait.settings": JSON.stringify({ toolDetailDensity: "overview" }),
    });
    const state1 = createClientState(legacyOverview, () => null);
    await state1.restore();
    expect(state1.members.settings().toolDetailDensity).toBe("standard");

    const legacyDetailed = makeStorage({
      "ait.settings": JSON.stringify({ toolDetailDensity: "detailed" }),
    });
    const state2 = createClientState(legacyDetailed, () => null);
    await state2.restore();
    expect(state2.members.settings().toolDetailDensity).toBe("detailed");

    const invalidSaved = makeStorage({
      "ait.settings": JSON.stringify({ toolDetailDensity: "super-verbose" }),
    });
    const state3 = createClientState(invalidSaved, () => null);
    await state3.restore();
    expect(state3.members.settings().toolDetailDensity).toBe("standard");

    state3.members.updateSettings({ toolDetailDensity: "verbose" });
    expect(state3.members.settings().toolDetailDensity).toBe("verbose");
    expect(JSON.parse(invalidSaved.data.get("ait.settings")!).toolDetailDensity).toBe("verbose");
  });

  test("Verbose treats Always expand reasoning as enabled", () => {
    expect(effectiveAutoExpandReasoning("compact", false)).toBe(false);
    expect(effectiveAutoExpandReasoning("standard", false)).toBe(false);
    expect(effectiveAutoExpandReasoning("detailed", false)).toBe(false);
    expect(effectiveAutoExpandReasoning("detailed", true)).toBe(true);
    expect(effectiveAutoExpandReasoning("verbose", false)).toBe(true);
    expect(effectiveAutoExpandReasoning("verbose", true)).toBe(true);
  });

  test("per-session override takes precedence over global setting and clears cleanly", () => {
    clearSessionWorkDetailOverrides();
    expect(sessionWorkDetailOverride("a1")).toBe(null);
    expect(resolveEffectiveWorkDetailLevel("a1", "standard")).toBe("standard");

    setSessionWorkDetailOverride("a1", "verbose");
    expect(sessionWorkDetailOverride("a1")).toBe("verbose");
    expect(resolveEffectiveWorkDetailLevel("a1", "compact")).toBe("verbose");
    expect(resolveEffectiveWorkDetailLevel("a2", "compact")).toBe("compact");

    setSessionWorkDetailOverride("a1", null);
    expect(sessionWorkDetailOverride("a1")).toBe(null);
    expect(resolveEffectiveWorkDetailLevel("a1", "compact")).toBe("compact");
  });
});

describe("work details grouping & summaries", () => {
  test("merges alternating thought and tool items into one work_group until a reply appears", () => {
    const items: StreamItem[] = [
      { id: "u1", turnId: "t1", createdAt: 1, kind: "user_message", text: "Fix build" },
      mkThought("th1", "t1", "Inspecting failing tests"),
      mkTool("tc1", "t1", { kind: "shell", command: "npm test" }),
      mkTool("tc2", "t1", { kind: "shell", command: "npm run lint" }),
      mkThought("th2", "t1", "Patching parser"),
      mkTool("tc3", "t1", { kind: "edit", path: "src/a.ts" }),
      mkTool("tc4", "t1", { kind: "edit", path: "src/b.ts" }),
      {
        id: "a1",
        turnId: "t1",
        createdAt: 2,
        kind: "assistant_message",
        markdown: "Fixed the parser and tests pass.",
        streaming: false,
        completedAt: 3,
      },
    ];

    const rows = groupStreamItemsToRows(items);
    expect(rows.map((r) => r.kind)).toEqual(["item", "work_group", "item"]);
    const group = rows[1]!;
    expect(group.kind).toBe("work_group");
    if (group.kind === "work_group") {
      expect(group.items.map((i) => i.id)).toEqual(["th1", "tc1", "tc2", "th2", "tc3", "tc4"]);
      expect(group.closedByFollowingItem).toBe(true);
    }
  });

  test("splits work groups on intermediate reply, error notification, or turn boundary", () => {
    const items: StreamItem[] = [
      mkThought("th1", "t1", "Step 1"),
      mkTool("tc1", "t1", { kind: "read", path: "src/a.ts", content: "" }),
      {
        id: "a1",
        turnId: "t1",
        createdAt: 2,
        kind: "assistant_message",
        markdown: "Found the issue, applying fix.",
        streaming: false,
      },
      mkTool("tc2", "t1", { kind: "edit", path: "src/a.ts" }),
      {
        id: "n1",
        turnId: "t1",
        createdAt: 3,
        kind: "notification",
        level: "error",
        title: "Build failed",
      },
      mkTool("tc3", "t2", { kind: "shell", command: "npm test" }),
    ];

    const rows = groupStreamItemsToRows(items);
    expect(rows.map((r) => r.kind)).toEqual([
      "work_group",
      "item",
      "work_group",
      "item",
      "work_group",
    ]);
    expect(rows[0]!.kind === "work_group" && rows[0]!.closedByFollowingItem).toBe(true);
    expect(rows[2]!.kind === "work_group" && rows[2]!.closedByFollowingItem).toBe(true);
    expect(rows[4]!.kind === "work_group" && rows[4]!.closedByFollowingItem).toBe(false);
  });

  test("summarizes tool categories concisely and deduplicates file paths", () => {
    const tools: ToolCallStreamItem[] = [
      mkTool("1", "t1", { kind: "edit", path: "src/a.ts" }),
      mkTool("2", "t1", { kind: "edit", path: "src/a.ts" }),
      mkTool("3", "t1", { kind: "write", path: "src/b.ts", content: "export {};\n" }),
      mkTool("4", "t1", { kind: "shell", command: "ls" }),
      mkTool("5", "t1", { kind: "shell", command: "npm test" }),
      mkTool("6", "t1", { kind: "shell", command: "npm run check" }),
    ];
    expect(summarizeToolCallsOverview(tools)).toBe("Edited 2 files, ran 3 commands");
  });

  test("extracts first non-empty reasoning line without markdown syntax", () => {
    expect(
      extractReasoningFirstLine("\n\n**Checking** `auth.ts` flow\nSecond line of reasoning"),
    ).toBe("Checking auth.ts flow");
    expect(extractReasoningFirstLine("   \n  ")).toBe(null);
  });
});

describe("projectWorkGroup across 4 levels × running / completed / error / waiting_approval", () => {
  const runningItems: readonly ProcessStreamItem[] = [
    mkThought("th1", "t1", "**Checking tests**\nDetailed analysis line 2", {
      elapsedMs: 800,
    }),
    mkTool("tc1", "t1", { kind: "edit", path: "src/a.ts" }, { status: "done", durationMs: 300 }),
    mkTool("tc2", "t1", { kind: "edit", path: "src/b.ts" }, { status: "done", durationMs: 400 }),
    mkTool(
      "tc3",
      "t1",
      { kind: "shell", command: "npm test" },
      { status: "running" },
    ),
  ];

  const completedItems: readonly ProcessStreamItem[] = [
    mkThought("th1", "t1", "**Checking tests**\nDetailed analysis line 2", {
      elapsedMs: 800,
    }),
    mkTool("tc1", "t1", { kind: "edit", path: "src/a.ts" }, { status: "done", durationMs: 300 }),
    mkTool("tc2", "t1", { kind: "edit", path: "src/b.ts" }, { status: "done", durationMs: 400 }),
    mkTool("tc3", "t1", { kind: "shell", command: "npm test" }, { status: "done", durationMs: 900 }),
  ];

  const errorItems: readonly ProcessStreamItem[] = [
    mkThought("th1", "t1", "Investigating failure"),
    mkTool("tc1", "t1", { kind: "read", path: "src/a.ts", content: "" }, { status: "done" }),
    mkTool(
      "tc2",
      "t1",
      { kind: "shell", command: "npm test", exitCode: 1 },
      { status: "error" },
    ),
  ];

  const pendingApprovalItems: readonly ProcessStreamItem[] = [
    mkThought("th1", "t1", "Preparing migration command"),
    mkTool("tc1", "t1", { kind: "read", path: "src/db.ts", content: "" }, { status: "done" }),
    mkTool(
      "tc2",
      "t1",
      { kind: "shell", command: "rm -rf build" },
      { status: "pending" },
    ),
    mkTool(
      "tc3",
      "t1",
      { kind: "unknown", rawName: "ask_user_question", fields: {} },
      { toolName: "ask_user_question", status: "running" },
    ),
  ];

  test("detailed steps stay flat between two commands and past a steered message, until the turn ends", () => {
    const done = [mkTool("a", "t1", { kind: "shell", command: "ls", exitCode: 0 }, { status: "done" })];
    const later = [mkTool("b", "t2", { kind: "shell", command: "pwd", exitCode: 0 }, { status: "done" })];
    const shownAs = (agentStatus: "running" | "idle", runningTurnIds: readonly string[]) => {
      const states = computeTurnStates([...done, ...later], { agentStatus, runningTurnIds });
      return projectWorkGroup({
        items: done,
        level: "detailed",
        turnState: turnStateFor(states, "t1"),
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      }).presentation;
    };
    expect(shownAs("running", ["t1", "t2"])).toBe("flat");
    expect(shownAs("idle", [])).toBe("collapsible");
  });

  test("running turn across all 4 levels", () => {
    const turnState = turnStateFor(
      computeTurnStates(runningItems, { agentStatus: "running" }),
      "t1",
    );
    expect(turnState.isActive).toBe(true);

    const compact = projectWorkGroup({
      items: runningItems,
      level: "compact",
      turnState,
      closedByFollowingItem: false,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(compact.presentation).toBe("collapsible");
    expect(compact.groupExpanded).toBe(false);
    expect(compact.headerTitle).toBe("Edited 2 files, ran 1 command");
    expect(compact.headerLiveDetail).toBe(null);
    expect(compact.headerReasoningPreview).toBe(null);
    expect(compact.thoughtDisplay).toBe("collapsed_no_preview");
    expect(compact.status).toBe("running");

    const standard = projectWorkGroup({
      items: runningItems,
      level: "standard",
      turnState,
      closedByFollowingItem: false,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(standard.presentation).toBe("collapsible");
    expect(standard.groupExpanded).toBe(false);
    expect(standard.headerTitle).toBe("Edited 2 files, ran 1 command");
    expect(standard.headerLiveDetail).toBe("Running npm test");
    expect(standard.thoughtDisplay).toBe("collapsed_preview");
    expect(standard.status).toBe("running");

    const detailed = projectWorkGroup({
      items: runningItems,
      level: "detailed",
      turnState,
      closedByFollowingItem: false,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(detailed.presentation).toBe("flat");
    expect(detailed.groupExpanded).toBe(true);
    expect(detailed.thoughtDisplay).toBe("collapsed_preview");
    expect(detailed.denseToolTitles).toBe(true);

    const verbose = projectWorkGroup({
      items: runningItems,
      level: "verbose",
      turnState,
      closedByFollowingItem: false,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(verbose.presentation).toBe("flat");
    expect(verbose.groupExpanded).toBe(true);
    expect(verbose.thoughtDisplay).toBe("expanded_full");
    expect(verbose.denseToolTitles).toBe(true);
  });

  test("completed turn collapses to one line in Compact, Standard, and Detailed; flat in Verbose", () => {
    const turnItems: StreamItem[] = [
      ...completedItems,
      {
        id: "a1",
        turnId: "t1",
        createdAt: 2000,
        kind: "assistant_message",
        markdown: "All done.",
        streaming: false,
        completedAt: 2500,
      },
    ];
    const turnState = turnStateFor(
      computeTurnStates(turnItems, { agentStatus: "idle" }),
      "t1",
    );
    expect(turnState.isCompleted).toBe(true);

    for (const level of ["compact", "standard", "detailed"] as const) {
      const p = projectWorkGroup({
        items: completedItems,
        level,
        turnState,
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      });
      expect(p.presentation).toBe("collapsible");
      expect(p.groupExpanded).toBe(false);
      expect(p.headerTitle).toBe("Edited 2 files, ran 1 command");
      expect(p.headerLiveDetail).toBe(null);
      expect(p.surfacedItems).toEqual([]);
    }

    const verbose = projectWorkGroup({
      items: completedItems,
      level: "verbose",
      turnState,
      closedByFollowingItem: true,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(verbose.presentation).toBe("flat");
    expect(verbose.groupExpanded).toBe(true);
    expect(verbose.thoughtDisplay).toBe("expanded_full");
  });

  test("errored tool calls are never hidden in any mode", () => {
    const turnState = turnStateFor(
      computeTurnStates(errorItems, { agentStatus: "error" }),
      "t1",
    );
    expect(turnState.hasError).toBe(true);
    expect(isAlwaysVisibleTool(errorItems[2] as ToolCallStreamItem)).toBe(true);

    for (const level of ["compact", "standard", "detailed"] as const) {
      const p = projectWorkGroup({
        items: errorItems,
        level,
        turnState,
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      });
      expect(p.status).toBe("error");
      expect(p.surfacedItems.map((t) => t.id)).toEqual(["tc2"]);
      // The closing list must not spring under the row that takes its place.
      expect(p.surfacesOnCollapse).toBe(true);
    }

    const verbose = projectWorkGroup({
      items: errorItems,
      level: "verbose",
      turnState,
      closedByFollowingItem: true,
      autoExpandReasoning: false,
      manualGroupOpen: null,
    });
    expect(verbose.presentation).toBe("flat");
    expect(verbose.surfacedItems).toEqual([]);
  });

  test("pending approval and active question tools are never hidden in any mode", () => {
    const turnState = turnStateFor(
      computeTurnStates(pendingApprovalItems, {
        agentStatus: "waiting_permission",
        hasPendingPermission: true,
      }),
      "t1",
    );
    expect(turnState.waitingApproval).toBe(true);
    expect(turnState.isActive).toBe(true);

    for (const level of ["compact", "standard"] as const) {
      const p = projectWorkGroup({
        items: pendingApprovalItems,
        level,
        turnState,
        closedByFollowingItem: false,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      });
      expect(p.presentation).toBe("collapsible");
      expect(p.surfacedItems.map((t) => t.id)).toEqual(["tc2", "tc3"]);
    }

    // Detailed (active) and Verbose are flat so all items are directly visible.
    for (const level of ["detailed", "verbose"] as const) {
      const p = projectWorkGroup({
        items: pendingApprovalItems,
        level,
        turnState,
        closedByFollowingItem: false,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      });
      expect(p.presentation).toBe("flat");
    }
  });

  test("thought-only group shows first-line preview in Standard/Detailed and hides it in Compact", () => {
    const streamingThought = [
      mkThought("th-live", "t1", "**Planning refactor**\nStep details here", {
        streaming: true,
      }),
    ];
    const settledThought = [
      mkThought("th-done", "t1", "**Planning refactor**\nStep details here", {
        streaming: false,
        elapsedMs: 1400,
      }),
    ];

    const liveState = turnStateFor(computeTurnStates(streamingThought), "t1");
    const doneState = turnStateFor(computeTurnStates(settledThought), "t1");

    expect(
      projectWorkGroup({
        items: streamingThought,
        level: "compact",
        turnState: liveState,
        closedByFollowingItem: false,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      }).headerReasoningPreview,
    ).toBe(null);

    expect(
      projectWorkGroup({
        items: streamingThought,
        level: "standard",
        turnState: liveState,
        closedByFollowingItem: false,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      }).headerReasoningPreview,
    ).toBe("Planning refactor");

    expect(
      projectWorkGroup({
        items: settledThought,
        level: "compact",
        turnState: doneState,
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      }).headerReasoningPreview,
    ).toBe(null);

    expect(
      projectWorkGroup({
        items: settledThought,
        level: "standard",
        turnState: doneState,
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: null,
      }).headerReasoningPreview,
    ).toBe("Planning refactor");
  });

  test("a step opened while Detailed shows steps flat keeps its group open as the turn ends", () => {
    const project = (isActive: boolean, open: boolean, manual: boolean | null = null) =>
      projectWorkGroup({
        items: completedItems,
        level: "detailed",
        turnState: { ...turnStateFor(computeTurnStates(completedItems), "t1"), isActive },
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: manual,
        hasOpenItem: () => open,
      }).groupExpanded;
    expect(project(true, true)).toBe(true);
    expect(project(false, true)).toBe(true);
    expect(project(false, false)).toBe(false);
    // Closing the group by hand wins over the step left open in it.
    expect(project(false, true, false)).toBe(false);
  });

  test("manual expand/collapse override is preserved across mode transitions", () => {
    const store = createWorkDetailExpansionStore();
    const g = store.groupSignal("work-group-t1-th1");
    expect(g()).toBe(null);
    g.set(true);

    const doneState = turnStateFor(computeTurnStates(completedItems), "t1");
    for (const level of ["compact", "standard", "detailed"] as const) {
      const p = projectWorkGroup({
        items: completedItems,
        level,
        turnState: doneState,
        closedByFollowingItem: true,
        autoExpandReasoning: false,
        manualGroupOpen: store.groupSignal("work-group-t1-th1")(),
      });
      expect(p.groupExpanded).toBe(true);
    }
  });

  test("2000-item session keeps stable row IDs and switches across all 4 modes in < 100ms", () => {
    const items: StreamItem[] = [];
    for (let turn = 0; turn < 250; turn++) {
      const turnId = `turn-${turn}`;
      items.push({
        id: `u-${turn}`,
        turnId,
        createdAt: turn * 10,
        kind: "user_message",
        text: `Prompt ${turn}`,
      });
      items.push(mkThought(`th-${turn}-a`, turnId, `First line ${turn}\nBody ${turn}`, { elapsedMs: 400 }));
      items.push(mkTool(`tc-${turn}-1`, turnId, { kind: "read", path: `src/f${turn}.ts`, content: "" }));
      items.push(mkTool(`tc-${turn}-2`, turnId, { kind: "edit", path: `src/f${turn}.ts` }));
      items.push(mkThought(`th-${turn}-b`, turnId, `Checking build ${turn}`, { elapsedMs: 300 }));
      items.push(mkTool(`tc-${turn}-3`, turnId, { kind: "shell", command: `test ${turn}` }));
      items.push(mkTool(`tc-${turn}-4`, turnId, { kind: "search", mode: "grep", query: `q${turn}`, matches: [] }));
      items.push({
        id: `a-${turn}`,
        turnId,
        createdAt: turn * 10 + 9,
        kind: "assistant_message",
        markdown: `Answer ${turn}`,
        streaming: false,
        completedAt: turn * 10 + 9,
      });
    }
    expect(items).toHaveLength(2000);

    const rows = groupStreamItemsToRows(items);
    const rowIds = rows.map((r) => r.id);
    const states = computeTurnStates(items, { agentStatus: "idle" });

    const start = performance.now();
    for (const level of WORK_DETAIL_LEVELS) {
      let projectedCount = 0;
      for (const row of rows) {
        if (row.kind !== "work_group") continue;
        projectWorkGroup({
          items: row.items,
          level: level as WorkDetailLevel,
          turnState: turnStateFor(states, row.turnId),
          closedByFollowingItem: row.closedByFollowingItem,
          autoExpandReasoning: false,
          manualGroupOpen: null,
        });
        projectedCount++;
      }
      expect(projectedCount).toBe(250);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(100);
    // Grouping does not depend on mode so row IDs never rebuild.
    expect(groupStreamItemsToRows(items).map((r) => r.id)).toEqual(rowIds);
  });
});

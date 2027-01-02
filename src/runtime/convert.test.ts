import { describe, expect, test } from "nsh/test";

import { applyTimeline, applyTree } from "./bind";
import { toSchedule, toUsage } from "./convert/catalog";
import { findTurnDiffInRows, readTurnSnapshot, snapshotDiff, toDiffResult, turnDiff } from "./convert/diff";
import { createStreamProjector, toPermission, toStreamState, toToolDetail } from "./convert/stream";
import { toAgent, toAgentStatus, toFeatureFlags, toMetrics, toSubagent, toWorkspace } from "./convert/tree";
import { gitRequest } from "./daemon-workspace";
import { agentView, sampleTree } from "./testing";
import {
  computeTurnStates,
  computeTurnStatesSplit,
  groupStreamItemsToRows,
  groupStreamItemsToRowsSplit,
  latestTurnStartedAtSplit,
  projectWorkGroup,
  turnStateFor,
} from "../stream/work-details";
import type { ProcessStreamItem } from "../stream/work-details";

const row = (id: string, body: unknown, lane = "tail") =>
  ({ id, lane, turnId: "t1", seq: 1, atMs: 1, body }) as never;
const snapshot = (rows: never[], epoch: string | null = "e1") => ({
  revision: 1,
  epoch,
  rows,
  phase: "ready" as const,
  hasOlder: false,
  loadingOlder: false,
  hasNewer: false,
  error: null,
});

describe("conversions", () => {
  test("ids are keys and statuses follow the table", () => {
    const workspace = toWorkspace(sampleTree.workspaces[0]!);
    expect(workspace.id).toBe("s1/w1");
    expect(workspace.projectId).toBe("s1/p1");
    expect(workspace.labelIds).toEqual(["s1/urgent"]);
    expect(toAgent(agentView).workspaceId).toBe("s1/w1");
    expect(toAgentStatus({ ...agentView, archived: true })).toBe("archived");
    expect(toAgentStatus({ ...agentView, pendingPermissions: 1 })).toBe("waiting_permission");
    expect(toAgentStatus({ ...agentView, status: "initializing" })).toBe("running");
    expect(toAgentStatus({ ...agentView, status: "closed" })).toBe("idle");
  });

  test("codex cloud locks the model once it has a session", () => {
    const cloud = { ...agentView, provider: "codex-cloud", status: "idle" as const, wire: {} };
    expect(toAgent(cloud).modelLocked).toBe(false);
    expect(toAgent({ ...cloud, wire: { persistence: { sessionId: "draft:1" } } }).modelLocked).toBe(false);
    expect(toAgent({ ...cloud, wire: { runtimeInfo: { sessionId: "thread" } } }).modelLocked).toBe(true);
    expect(toAgent({ ...cloud, status: "running" }).modelLocked).toBe(true);
    expect(toAgent({ ...cloud, provider: "codex", status: "running" }).modelLocked).toBe(false);
  });

  test("tool details use the contract's field names", () => {
    expect(toToolDetail({ type: "edit", filePath: "a", oldString: "x", newString: "y" })).toMatchObject({
      kind: "edit",
      path: "a",
      oldText: "x",
      newText: "y",
    });
    expect(toToolDetail({ type: "plan", text: "do" })).toEqual({ kind: "plain_text", text: "do" });
    expect(toToolDetail({ type: "search", query: "q", filePaths: ["a"] })).toMatchObject({
      matches: [{ path: "a" }],
    });
    expect(toToolDetail({ type: "sub_agent", subAgentType: "Explore", actions: [] })).toMatchObject({
      title: "Explore",
    });
    expect(toToolDetail({ type: "mystery", input: 1 }, { name: "x" })).toMatchObject({ kind: "unknown", rawName: "x" });
  });

  test("rows keep their converted identity and the footer fills the last answer", () => {
    const answer = row("r1", { kind: "assistant_message", text: "a", streaming: false });
    const failed = row("r2", { kind: "error", message: "boom" }, "head");
    const footer = row("r3", { kind: "turn_footer", startedAtMs: 10, endedAtMs: 25, running: false });
    const first = toStreamState(snapshot([answer, failed]));
    const second = toStreamState(snapshot([answer, failed, footer]));
    expect(first.head[0]).toMatchObject({ kind: "notification", level: "error", title: "boom" });
    expect(second.head[0] === first.head[0]).toBe(true);
    expect(second.tail[0]).toMatchObject({ elapsedMs: 15, completedAt: 25 });
    expect(toStreamState(snapshot([answer, failed, footer])).tail[0] === second.tail[0]).toBe(true);
  });

  test("the files the Host recorded show under the turn's answer, never as an entry", () => {
    const answer = row("a", { kind: "assistant_message", text: "hi", messageId: "m" });
    const wire = (files: unknown[], more = {}) => ({
      type: "plugin", pluginId: "ait", kind: "turn-changes", version: 1, id: "x", data: { files }, ...more,
    });
    const patch = "@@ -1,1 +1,2 @@\n-old\n+new\n+line\n";
    const file = { path: "src/a.ts", added: false, deleted: false, additions: 2, deletions: 1, patch };
    const plugin = (id: string, body: unknown) => row(id, { kind: "plugin", wire: body });
    const recorded = plugin("p", wire([file]));
    const state = toStreamState(snapshot([answer, recorded]));
    expect(state.tail).toHaveLength(1);
    expect(state.tail[0]).toMatchObject({
      changes: {
        turnId: "t1",
        files: [{ path: "src/a.ts", status: "modified", additions: 2, deletions: 1 }],
        totalAdditions: 2,
        totalDeletions: 1,
      },
    });
    expect(toStreamState(snapshot([answer, recorded])).tail[0] === state.tail[0]).toBe(true);
    for (const other of [
      wire([]),
      wire([file], { version: 2 }),
      wire([{ ...file, path: "../out" }]),
      wire([file], { pluginId: "other", kind: "card" }),
    ]) {
      const shown = toStreamState(snapshot([answer, plugin("q", other)]));
      expect(shown.tail).toHaveLength(1);
      expect((shown.tail[0] as { changes?: unknown }).changes).toBe(undefined);
    }
    const files = readTurnSnapshot(wire([file]))!;
    expect(snapshotDiff(files, "src/a.ts")?.patch).toBe(
      `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n${patch}`,
    );
    expect(snapshotDiff(files, "src/b.ts")).toBe(undefined);
  });

  test("turn-changes in a tool-only turn never attach to the previous turn's answer", () => {
    const untagged = (id: string, body: unknown, turnId: string | null = null) =>
      ({ id, lane: "tail", turnId, seq: 1, atMs: 1, body }) as never;
    const wire = (path: string) => ({
      type: "plugin",
      pluginId: "ait",
      kind: "turn-changes",
      version: 1,
      id: `tc-${path}`,
      data: {
        files: [{ path, added: false, deleted: false, additions: 1, deletions: 0, patch: "@@ -1,1 +1,2 @@\n+x\n" }],
      },
    });
    const rows = [
      untagged("msg:1", { kind: "user_message", text: "first", messageId: "1", delivery: "delivered", imageCount: 0, imageSources: [], voiceTranscript: [], author: null, origin: null, rewindModes: [], wire: {} }),
      untagged("seq:2", { kind: "assistant_message", text: "done", streaming: false }),
      untagged("turn:msg:1", { kind: "turn_footer", running: false, startedAtMs: 1, endedAtMs: 2, outcome: "completed" }),
      untagged("msg:2", { kind: "user_message", text: "second", messageId: "2", delivery: "delivered", imageCount: 0, imageSources: [], voiceTranscript: [], author: null, origin: null, rewindModes: [], wire: {} }),
      untagged("tool:1", { kind: "tool_call", call: { callId: "c1", name: "edit", status: "completed", summary: "edit", detail: { type: "edit", filePath: "src/b.ts" }, error: null, expanded: false } }),
      untagged("seq:5", { kind: "plugin", wire: wire("src/b.ts") }),
    ];
    const state = toStreamState(snapshot(rows));
    const prevAnswer = state.tail.find((item) => item.id === "seq:2");
    expect((prevAnswer as { changes?: unknown })?.changes).toBe(undefined);
    const turnChanges = state.tail.find((item) => item.kind === "turn_changes");
    expect(turnChanges).toMatchObject({
      kind: "turn_changes",
      changes: {
        files: [{ path: "src/b.ts", status: "modified", additions: 1, deletions: 0 }],
        totalAdditions: 1,
        totalDeletions: 0,
      },
    });
    // Diff lookup finds untagged turn-changes by its synthetic turnId, by empty turnId, and when
    // the answer has a turnId while the plugin row does not.
    const syntheticTurnId = (turnChanges as { changes: { turnId: string } }).changes.turnId;
    expect(findTurnDiffInRows(rows, syntheticTurnId, "src/b.ts")?.patch).toContain("src/b.ts");
    expect(findTurnDiffInRows(rows, "", "src/b.ts")?.patch).toContain("src/b.ts");
    const mixedRows = [
      untagged("a1", { kind: "assistant_message", text: "hi", streaming: false }, "t-mixed"),
      untagged("p1", { kind: "plugin", wire: wire("src/c.ts") }, null),
    ];
    expect(findTurnDiffInRows(mixedRows, "t-mixed", "src/c.ts")?.patch).toContain("src/c.ts");
  });

  test("compaction rows preserve trigger (auto/manual) and status", () => {
    const autoRow = row("c1", { kind: "compaction", status: "completed", trigger: "auto", preTokens: 12000 });
    const manualRow = row("c2", { kind: "compaction", status: "completed", trigger: "manual", preTokens: null });
    const state = toStreamState(snapshot([autoRow, manualRow]));
    expect(state.tail[0]).toMatchObject({ kind: "compaction", status: "completed", trigger: "auto", tokensBefore: 12000 });
    expect(state.tail[1]).toMatchObject({ kind: "compaction", status: "completed", trigger: "manual" });
  });

  test("steered turn steps stay flat end-to-end from Rust-projected rows with and without turnId", () => {
    for (const withTurnId of [true, false]) {
      const tid = (id: string) => (withTurnId ? id : null);
      const r = (id: string, turnId: string | null, body: unknown) =>
        ({ id, lane: "tail", turnId, seq: 1, atMs: 100, body }) as never;
      const userBody = (text: string, messageId: string) => ({
        kind: "user_message",
        text,
        messageId,
        delivery: "delivered",
        imageCount: 0,
        imageSources: [],
        voiceTranscript: [],
        author: null,
        origin: null,
        rewindModes: [],
        wire: {},
      });
      const toolBody = (callId: string, command: string) => ({
        kind: "tool_call",
        call: {
          callId,
          name: "shell",
          status: "completed",
          summary: command,
          detail: { type: "shell", command, exitCode: 0 },
          error: null,
          expanded: false,
        },
      });
      const runningRows = [
        r("msg:a", tid("t0"), userBody("old", "a")),
        r("tool:0", tid("t0"), toolBody("0", "echo old")),
        r("seq:3", tid("t0"), { kind: "assistant_message", text: "finished", streaming: false }),
        r(withTurnId ? "turn:t0" : "turn:msg:a", tid("t0"), {
          kind: "turn_footer",
          running: false,
          startedAtMs: 10,
          endedAtMs: 20,
          outcome: "completed",
        }),
        r("msg:b", tid("t1"), userBody("two", "b")),
        r("tool:1", tid("t1"), toolBody("1", "ls")),
        r(withTurnId ? "turn:t1" : "turn:msg:b", tid("t1"), {
          kind: "turn_footer",
          running: true,
          startedAtMs: 100,
          endedAtMs: null,
          outcome: null,
        }),
        r("msg:c", tid("t2"), userBody("also", "c")),
        r("tool:2", tid("t2"), toolBody("2", "pwd")),
        r(withTurnId ? "turn:t2" : "turn:msg:c", tid("t2"), {
          kind: "turn_footer",
          running: true,
          startedAtMs: 100,
          endedAtMs: null,
          outcome: null,
        }),
      ];
      const runningState = toStreamState(snapshot(runningRows));
      const runningStates = computeTurnStates(runningState.tail, {
        agentStatus: "running",
        runningTurnIds: runningState.runningTurnIds,
      });
      const oldTool = runningState.tail.find((i) => i.id === "tool:0") as ProcessStreamItem;
      const steeredTool = runningState.tail.find((i) => i.id === "tool:1") as ProcessStreamItem;
      expect(
        projectWorkGroup({
          items: [oldTool],
          level: "detailed",
          turnState: turnStateFor(runningStates, oldTool.turnId),
          closedByFollowingItem: true,
          autoExpandReasoning: false,
          manualGroupOpen: null,
        }).presentation,
      ).toBe("collapsible");
      expect(
        projectWorkGroup({
          items: [steeredTool],
          level: "detailed",
          turnState: turnStateFor(runningStates, steeredTool.turnId),
          closedByFollowingItem: true,
          autoExpandReasoning: false,
          manualGroupOpen: null,
        }).presentation,
      ).toBe("flat");

      const idleRows = runningRows.map((one: Record<string, unknown>) => {
        const body = one.body as Record<string, unknown>;
        return (body.kind === "turn_footer" && body.running
          ? { ...one, body: { ...body, running: false, endedAtMs: 200, outcome: "completed" } }
          : one) as never;
      });
      const idleState = toStreamState(snapshot(idleRows));
      const idleStates = computeTurnStates(idleState.tail, {
        agentStatus: "idle",
        runningTurnIds: idleState.runningTurnIds,
      });
      const settledTool = idleState.tail.find((i) => i.id === "tool:1") as ProcessStreamItem;
      expect(
        projectWorkGroup({
          items: [settledTool],
          level: "detailed",
          turnState: turnStateFor(idleStates, settledTool.turnId),
          closedByFollowingItem: true,
          autoExpandReasoning: false,
          manualGroupOpen: null,
        }).presentation,
      ).toBe("collapsible");
    }
  });

  test("user messages carry imageSources, voiceTranscript, and author", () => {
    const typed = row("u1", {
      kind: "user_message",
      text: "look at this",
      messageId: "m1",
      delivery: "delivered",
      imageCount: 2,
      imageSources: ["/host/a.png", " https://example.com/b.png ", ""],
      voiceTranscript: [
        { role: "user", text: "spoke" },
        { role: "assistant", text: "replied" },
      ],
      author: { kind: "guest", userId: "u-9", shareId: "sh-1", displayName: "Bob" },
      origin: null,
      rewindModes: ["conversation"],
      wire: {},
    });
    const fallback = row("u2", {
      kind: "user_message",
      text: "",
      messageId: "m2",
      delivery: "delivered",
      imageCount: 1,
      origin: null,
      rewindModes: [],
      wire: {
        imageSources: ["data:image/png;base64,AA=="],
        author: { kind: "agent", shortId: "ag-4" },
      },
    });
    const state = toStreamState(snapshot([typed, fallback]));
    expect(state.tail[0]).toMatchObject({
      kind: "user_message",
      text: "look at this",
      imageSources: ["/host/a.png", "https://example.com/b.png"],
      voiceTranscript: [
        { role: "user", text: "spoke" },
        { role: "assistant", text: "replied" },
      ],
      author: { kind: "guest", userId: "u-9", shareId: "sh-1", displayName: "Bob" },
    });
    expect(state.tail[1]).toMatchObject({
      kind: "user_message",
      text: "",
      imageSources: ["data:image/png;base64,AA=="],
      author: { kind: "agent", shortId: "ag-4" },
    });
  });

  test("unwraps <ait-input kind=\"agent_notice\"> and maps origin kind to a human label", () => {
    const rawEnvelope = row("u-notice", {
      kind: "user_message",
      text: '<ait-input kind="agent_notice">\nAgent "Sync" finished.\nAll 5 checks passed.\n</ait-input>',
      messageId: "m-n1",
      delivery: "delivered",
      imageCount: 0,
      origin: null,
      rewindModes: [],
      wire: {},
    });
    const parsedOrigin = row("u-origin", {
      kind: "user_message",
      text: "Agent \"Sync\" finished.",
      messageId: "m-n2",
      delivery: "delivered",
      imageCount: 0,
      origin: "agent_notice",
      rewindModes: [],
      wire: {},
    });
    const state = toStreamState(snapshot([rawEnvelope, parsedOrigin]));
    expect(state.tail[0]).toMatchObject({
      kind: "user_message",
      text: 'Agent "Sync" finished.\nAll 5 checks passed.',
      sourceLabel: "Agent notice · Ait",
      originKind: "agent_notice",
    });
    expect(state.tail[1]).toMatchObject({
      kind: "user_message",
      text: 'Agent "Sync" finished.',
      sourceLabel: "Agent notice · Ait",
      originKind: "agent_notice",
    });
  });

  test("toAgentStatus honors attentionReason error/permission and toSubagent preserves remoteHostId", () => {
    const baseView = {
      key: "linux/sub-1",
      serverId: "linux",
      agentId: "sub-1",
      workspaceId: "ws-1",
      parentAgentId: null,
      provider: "claude",
      model: "sonnet",
      modeId: "auto",
      thinkingOptionId: null,
      cwd: "/tmp",
      title: "Worker 1",
      status: "idle" as const,
      turnStartedAtMs: null,
      pendingPermissions: 0,
      queued: 0,
      requiresAttention: true,
      archived: false,
      usage: null,
      lastError: null,
      updatedAtMs: 100,
      wire: {},
    };
    expect(toAgentStatus({ ...baseView, wire: { attentionReason: "error" } })).toBe("error");
    expect(toAgentStatus({ ...baseView, wire: { attentionReason: "permission" } })).toBe("waiting_permission");
    expect(toAgentStatus({ ...baseView, wire: { turn: { phase: "open" } } })).toBe("running");

    const remoteSub = toSubagent(
      { ...baseView, wire: { attentionReason: "error" } },
      { serverId: "mac", agentId: "root-1" },
    );
    expect(remoteSub).toMatchObject({
      id: "linux/sub-1",
      parentAgentId: "mac/root-1",
      remoteHostId: "linux",
      status: "error",
    });
  });

  test("a permission's actions become options that carry their id", () => {
    const permission = toPermission(
      {
        requestId: "p",
        kind: "tool",
        title: "Run",
        detail: { type: "shell", command: "ls" },
        actions: [{ id: "no", label: "Deny", variant: "danger" }],
        wire: {},
      } as never,
      "s1/a1",
    );
    expect(permission.kind).toBe("commandExecution");
    expect(permission.options[0]).toEqual({
      id: "no",
      label: "Deny",
      emphasis: "destructive",
      payload: { actionId: "no" },
    });
  });

  test("a permission keeps the core's phase and why the provider asks", () => {
    const permission = toPermission(
      {
        requestId: "p",
        kind: "tool",
        title: "Run",
        description: "Writes outside",
        actions: [],
        phase: "uncertain",
        error: { message: "Connection lost" },
        wire: { metadata: { decisionReason: "Safety check", bypassSafetyCheck: true } },
      } as never,
      "s1/a1",
    );
    expect(permission.phase).toBe("uncertain");
    expect(permission.error).toBe("Connection lost");
    expect(permission.reason).toBe("Writes outside\nSafety check");
    expect(permission.bypassSafetyCheck).toBe(true);
  });

  test("a permission never hides what it asks for when the provider describes nothing", () => {
    const ask = (wire: Record<string, unknown>) =>
      toPermission({ requestId: "p", kind: "tool", title: "Bash", actions: [], wire } as never, "s1/a1");
    const raw = ask({ name: "Bash", input: { command: "rm -rf build", timeout: 5 } });
    expect(JSON.stringify(raw.toolDetail)).toContain("rm -rf build");
    expect(JSON.stringify(raw.toolDetail)).toContain("timeout");

    const command = ask({ name: "commandExecution", input: { command: "ls", cwd: "/w" } });
    expect(command.kind).toBe("commandExecution");
    expect(command.toolDetail).toEqual({ kind: "shell", command: "ls", cwd: "/w" });
    // An argument the card has no place for: everything shows raw.
    const more = ask({ name: "commandExecution", input: { command: "ls", sandbox: "off" } });
    expect(JSON.stringify(more.toolDetail)).toContain("sandbox");
  });

  test("structured diffs and turn diffs become unified patches", () => {
    const diff = toDiffResult([
      {
        path: "a",
        isNew: false,
        isDeleted: false,
        additions: 1,
        deletions: 0,
        hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1, lines: [{ type: "add", content: "x" }] }],
      },
    ]);
    expect(diff.patch).toContain("@@ -1,0 +1,1 @@\n+x");
    expect(diff.files[0]).toMatchObject({ path: "a", status: "modified", additions: 1 });
    const turn = turnDiff([{ detail: { type: "edit", filePath: "b", oldString: "1", newString: "2\n3" } }]);
    expect(turn.files[0]).toMatchObject({ additions: 2, deletions: 1 });
  });

  test("git actions name their checkout method", () => {
    expect(gitRequest("merge_pr", "/r", "w", {})[1]).toEqual({ cwd: "/r", mergeMethod: "merge" });
    expect(gitRequest("reset_workspace", "/r", "w", {})[0]).toBe("checkout.reset_workspace.request");
  });

  test("host stats convert availableBytes disks and feature flags", () => {
    expect(
      toFeatureFlags([
        "hostStats",
        "agentTimelinePromptIndex",
        "providerPresets",
        "agentModelPresetSelection",
        "agentConfigApply",
      ]),
    ).toMatchObject({
      hostStats: true,
      agentTimelinePromptIndex: true,
      providerPresets: true,
      agentModelPresetSelection: true,
      agentConfigApply: true,
    });
    expect(toFeatureFlags([])).toMatchObject({
      hostStats: false,
      agentTimelinePromptIndex: false,
      providerPresets: false,
      agentModelPresetSelection: false,
      agentConfigApply: false,
    });
    expect(
      toAgent({
        ...agentView,
        cwd: "/work/demo",
        wire: { modelPresetRevision: 3, hasSelectedModelPreset: true },
      }),
    ).toMatchObject({
      cwd: "/work/demo",
      modelPresetRevision: 3,
      hasSelectedModelPreset: true,
    });
    const metrics = toMetrics({
      platform: "linux",
      cpuCount: 8,
      uptimeSeconds: 7200,
      current: {
        at: 1000,
        cpuPercent: null,
        memoryUsedBytes: 400,
        memoryTotalBytes: 1000,
        memoryPressurePercent: 25,
        rxBytesPerSecond: 1024,
        txBytesPerSecond: 512,
      },
      disks: [{ mount: "/", totalBytes: 1000, availableBytes: 250 }],
    });
    expect(metrics).toMatchObject({
      platform: "linux",
      cpuCount: 8,
      uptimeSeconds: 7200,
      cpuPercentRaw: null,
      memoryPressurePercent: 25,
      diskTotalBytes: 1000,
      diskAvailableBytes: 250,
      diskUsedBytes: 750,
      netRxBytesPerSec: 1024,
      netTxBytesPerSec: 512,
    });
  });

  test("schedules convert once cadence, target agent config, limits, and runs", () => {
    const converted = toSchedule("s1", {
      id: "sch-1",
      workspaceId: "w1",
      name: "One-time run",
      prompt: "Run check",
      status: "active",
      cadence: { type: "once", at: "2030-05-01T10:00:00.000Z" },
      target: {
        type: "new-agent",
        config: {
          provider: "claude",
          model: "sonnet",
          thinkingOptionId: "high",
          modeId: "auto",
          archiveOnFinish: true,
        },
      },
      maxRuns: 3,
      expiresAt: "2030-06-01T10:00:00.000Z",
      runs: [
        {
          id: "run-1",
          scheduledFor: "2030-05-01T10:00:00.000Z",
          startedAt: "2030-05-01T10:00:01.000Z",
          endedAt: "2030-05-01T10:00:05.000Z",
          status: "succeeded",
          agentId: "a-run-1",
          workspaceId: "w1",
          output: "All good",
          error: null,
        },
      ],
    });
    expect(converted.cadence).toEqual({ kind: "once", at: "2030-05-01T10:00:00.000Z" });
    expect(converted.targetType).toBe("new-agent");
    expect(converted.archiveOnFinish).toBe(true);
    expect(converted.thinkingOptionId).toBe("high");
    expect(converted.modeId).toBe("auto");
    expect(converted.maxRuns).toBe(3);
    expect(converted.runs?.[0]).toMatchObject({
      id: "run-1",
      status: "succeeded",
      agentId: "s1/a-run-1",
      workspaceId: "s1/w1",
      output: "All good",
    });
  });
});

describe("patches", () => {
  test("a patch applies in order and a missed one asks for the snapshot", () => {
    const answer = row("r1", { kind: "assistant_message", text: "a", streaming: true });
    const other = row("r0", { kind: "error", message: "m" });
    const state = snapshot([other, answer]);
    const patch = {
      baseRevision: 1,
      revision: 2,
      epoch: "e2",
      ops: [{ op: "append", index: 1, id: "r1", text: "b" }],
      phase: "ready",
      hasOlder: false,
      loadingOlder: false,
      hasNewer: false,
      error: null,
    } as never;
    const next = applyTimeline(state as never, patch)!;
    expect(next.epoch).toBe("e2");
    expect(next.rows[0] === state.rows[0]).toBe(true);
    expect(next.rows[1]).toMatchObject({ body: { text: "ab" } });
    expect(applyTimeline(next, patch)).toBeNull();
  });

  test("a tree patch replaces only the rows it names", () => {
    const changed = { ...sampleTree.workspaces[0]!, pinned: true };
    const patch = {
      baseRevision: 1,
      revision: 2,
      projects: [],
      workspaces: [changed],
      agents: [],
      removedProjects: [],
      removedWorkspaces: [],
      removedAgents: ["s1/a1"],
      listed: [],
    };
    const next = applyTree(sampleTree, patch)!;
    expect(next.projects === sampleTree.projects).toBe(true);
    expect(next.workspaces[0]).toBe(changed);
    expect(next.agents).toEqual([]);
    expect(applyTree(next, patch)).toBeNull();
  });
});

describe("provider quotas", () => {
  const window = { id: "5h", label: "5 hours", usedPct: 42, resetsAt: "2027-01-02T07:00:00Z" };

  test("the windows, plan and balance are the provider's own fields", () => {
    const [report] = toUsage("s", {
      fetchedAt: "2027-01-02T05:00:00Z",
      providers: [{
        providerId: "claude", displayName: "Claude", status: "available", planLabel: "Max",
        windows: [window], balances: [{ id: "b", label: "Balance", remaining: 12, unit: "cny" }],
      }],
    }, {}, new Set(["s/claude/5h"]));
    expect(report!.planBadge).toBe("Max");
    expect(report!.windows.map((one) => [one.id, one.used, one.pinned])).toEqual([["5h", 42, true]]);
    expect(report!.balance).toEqual({ currency: "CNY", remaining: 12, total: undefined });
  });

  test("a failed read keeps the last quotas with their own time", () => {
    const [report] = toUsage("s", {
      fetchedAt: "2027-01-02T05:00:00Z",
      providers: [{
        providerId: "claude", displayName: "Claude", status: "error", planLabel: null, windows: [],
        error: "Rate limited",
        lastSuccessful: { fetchedAt: "2027-01-02T04:00:00Z", report: { status: "available", windows: [window] } },
      }],
    }, {}, new Set());
    expect(report!.status).toBe("error");
    expect(report!.error).toBe("Rate limited");
    expect(report!.stale).toBe(true);
    expect(report!.windows.length).toBe(1);
    expect(report!.updatedAt).toBe(Date.parse("2027-01-02T04:00:00Z"));
  });

  test("preserves unavailable problems, balances, details, and unknown usedPct without inventing 0", () => {
    const reports = toUsage("s", {
      fetchedAt: "2027-01-02T05:00:00Z",
      providers: [
        {
          providerId: "claude",
          displayName: "Claude",
          status: "available",
          planLabel: "Max",
          windows: [
            { id: "missing", label: "Weekly", usedPct: null, remainingPct: null },
            { id: "rem", label: "5h", remainingPct: 35, shortfallPct: 12, tone: "warning" },
          ],
          balances: [
            { id: "credit", label: "Extra usage", used: 12.5, remaining: 37.5, limit: 50, unit: "usd" },
          ],
          details: [{ id: "tier", label: "Tier", value: "Max 20x", tone: "ok" }],
        },
        {
          providerId: "codex",
          displayName: "Codex",
          status: "unavailable",
          planLabel: null,
          windows: [],
          problem: { kind: "rejected", status: 401, refreshedBy: "codex login" },
        },
        {
          providerId: "gemini",
          displayName: "Gemini",
          status: "unavailable",
          planLabel: null,
          windows: [],
          problem: { kind: "expired", expiresAt: "2027-01-02T01:00:00Z", refreshedBy: "gemini auth" },
        },
        {
          providerId: "opencode",
          displayName: "OpenCode",
          status: "unavailable",
          planLabel: null,
          windows: [],
          problem: { kind: "no_quota", detail: "Provider does not expose quotas" },
        },
      ],
    }, {}, new Set());

    expect(reports[0]!.windows[0]!.unknown).toBe(true);
    expect(reports[0]!.windows[1]!.unknown).toBeUndefined();
    expect(reports[0]!.windows[1]!.used).toBe(65);
    expect(reports[0]!.windows[1]!.shortfallPct).toBe(12);
    expect(reports[0]!.balances?.[0]).toMatchObject({
      label: "Extra usage",
      currency: "USD",
      used: 12.5,
      remaining: 37.5,
      total: 50,
    });
    expect(reports[0]!.details?.[0]).toEqual({ id: "tier", label: "Tier", value: "Max 20x", tone: "ok" });

    expect(reports[1]!.status).toBe("unavailable");
    expect(reports[1]!.problem).toEqual({ kind: "rejected", status: 401, refreshedBy: "codex login" });
    expect(reports[2]!.problem).toEqual({
      kind: "expired",
      expiresAt: "2027-01-02T01:00:00Z",
      refreshedBy: "gemini auth",
    });
    expect(reports[3]!.problem).toEqual({ kind: "no_quota", detail: "Provider does not expose quotas" });
  });
});

function buildLongConversation(totalRows: number) {
  const rows: Record<string, unknown>[] = [];
  let seq = 1;
  let turnIndex = 0;
  // Build turns of 5 rows each (user, thought, tool, answer, footer) until totalRows - 2.
  while (rows.length + 5 <= totalRows - 2) {
    const tid = `turn-${turnIndex++}`;
    rows.push({
      id: `u-${seq}`,
      lane: "tail",
      turnId: tid,
      seq: seq++,
      atMs: 1000 + seq,
      body: {
        kind: "user_message",
        text: `Prompt ${turnIndex}`,
        messageId: `m-${seq}`,
        delivery: "delivered",
        imageCount: 0,
        imageSources: [],
        voiceTranscript: [],
        author: null,
        origin: null,
        rewindModes: [],
        wire: {},
      },
    });
    rows.push({
      id: `th-${seq}`,
      lane: "tail",
      turnId: tid,
      seq: seq++,
      atMs: 1000 + seq,
      body: { kind: "thought", text: "Reasoning step", streaming: false, durationMs: 120, expanded: false },
    });
    rows.push({
      id: `tc-${seq}`,
      lane: "tail",
      turnId: tid,
      seq: seq++,
      atMs: 1000 + seq,
      body: {
        kind: "tool_call",
        call: {
          callId: `c-${seq}`,
          name: "read",
          status: "completed",
          summary: `Read file ${turnIndex}`,
          detail: { type: "read", filePath: `src/file-${turnIndex}.ts` },
          error: null,
          expanded: false,
        },
      },
    });
    rows.push({
      id: `a-${seq}`,
      lane: "tail",
      turnId: tid,
      seq: seq++,
      atMs: 1000 + seq,
      body: { kind: "assistant_message", text: `Answer for turn ${turnIndex}.`, streaming: false },
    });
    rows.push({
      id: `f-${seq}`,
      lane: "tail",
      turnId: tid,
      seq: seq++,
      atMs: 1000 + seq,
      body: { kind: "turn_footer", running: false, startedAtMs: 1000, endedAtMs: 1500, outcome: "completed" },
    });
  }
  const activeTid = `turn-${turnIndex}`;
  rows.push({
    id: `u-active`,
    lane: "tail",
    turnId: activeTid,
    seq: seq++,
    atMs: 1000 + seq,
    body: {
      kind: "user_message",
      text: "Active prompt",
      messageId: "m-active",
      delivery: "delivered",
      imageCount: 0,
      imageSources: [],
      voiceTranscript: [],
      author: null,
      origin: null,
      rewindModes: [],
      wire: {},
    },
  });
  const headIndex = rows.length;
  rows.push({
    id: "a-streaming",
    lane: "head",
    turnId: activeTid,
    seq: seq++,
    atMs: 1000 + seq,
    body: { kind: "assistant_message", text: "Streaming start", streaming: true },
  });
  rows.push({
    id: "f-streaming",
    lane: "head",
    turnId: activeTid,
    seq: seq++,
    atMs: 1000 + seq,
    body: { kind: "turn_footer", running: true, startedAtMs: 2000, endedAtMs: null, outcome: null },
  });
  return {
    headIndex,
    activeTid,
    snap: snapshot(rows as never[]) as never,
  };
}

describe("streaming performance and incremental parity", () => {
  test("createStreamProjector preserves tail identity and matches toStreamState across streaming, settlement, footer/plugin, and prepend", () => {
    const project = createStreamProjector();
    const { headIndex, activeTid, snap: initial } = buildLongConversation(40);
    let cur = initial as ReturnType<typeof snapshot>;

    const first = project(cur);
    expect(first).toEqual(toStreamState(cur));

    // Streaming delta in head reuses tail reference and keeps exact parity.
    const appendPatch = {
      baseRevision: cur.revision,
      revision: cur.revision + 1,
      epoch: cur.epoch,
      phase: "ready" as const,
      hasOlder: false,
      loadingOlder: false,
      hasNewer: false,
      error: null,
      ops: [{ op: "append" as const, index: headIndex, id: "a-streaming", text: " more" }],
    };
    cur = applyTimeline(cur as never, appendPatch as never) as never;
    const second = project(cur, headIndex);
    expect(second.tail).toBe(first.tail);
    expect(second).toEqual(toStreamState(cur));

    // Trailing open work_group across tail -> head matches full grouping & turn states.
    const tailThought = row("th-open", { kind: "thought", text: "thinking", streaming: false, durationMs: 10 }, "tail");
    const headTool = row(
      "tc-open",
      {
        kind: "tool_call",
        call: { callId: "c-open", name: "shell", status: "running", summary: "ls", detail: { type: "shell", command: "ls" }, error: null, expanded: false },
      },
      "head",
    );
    const crossSnap = snapshot([tailThought, headTool]);
    const crossState = createStreamProjector()(crossSnap);
    expect(groupStreamItemsToRowsSplit(crossState.tail, crossState.head)).toEqual(
      groupStreamItemsToRows([...crossState.tail, ...crossState.head]),
    );
    const splitStates = computeTurnStatesSplit(crossState.tail, crossState.head, {
      agentStatus: "running",
      runningTurnIds: crossState.runningTurnIds,
    });
    const fullStates = computeTurnStates([...crossState.tail, ...crossState.head], {
      agentStatus: "running",
      runningTurnIds: crossState.runningTurnIds,
    });
    expect([...splitStates.entries()]).toEqual([...fullStates.entries()]);
    expect(splitStates.size).toBe(fullStates.size);

    // Settlement: head assistant_message moves to tail and a new head starts; projector stays exact.
    const settledRows = cur.rows.slice();
    settledRows[headIndex] = {
      ...(settledRows[headIndex] as Record<string, unknown>),
      lane: "tail",
      body: { kind: "assistant_message", text: "Streaming start more", streaming: false },
    } as never;
    settledRows[headIndex + 1] = {
      ...(settledRows[headIndex + 1] as Record<string, unknown>),
      lane: "tail",
      body: { kind: "turn_footer", running: false, startedAtMs: 2000, endedAtMs: 2500, outcome: "completed" },
    } as never;
    settledRows.push({
      id: "th-next",
      lane: "head",
      turnId: `${activeTid}-next`,
      seq: 9999,
      atMs: 3000,
      body: { kind: "thought", text: "Next", streaming: true, durationMs: null, expanded: false },
    } as never);
    const settledSnap = snapshot(settledRows as never[]);
    const third = project(settledSnap, headIndex);
    expect(third).toEqual(toStreamState(settledSnap));

    // Prepending older history invalidates prefix checkpoint cleanly.
    const prepended = snapshot([
      row("u-older", {
        kind: "user_message",
        text: "Older",
        messageId: "m-older",
        delivery: "delivered",
        imageCount: 0,
        imageSources: [],
        voiceTranscript: [],
        author: null,
        origin: null,
        rewindModes: [],
        wire: {},
      }),
      ...settledRows,
    ] as never[]);
    const fourth = project(prepended, 0);
    expect(fourth).toEqual(toStreamState(prepended));
  });

  test("measures per-frame streaming cost for 500-row and 2000-row conversations", () => {
    const frames = 80;
    for (const size of [500, 2000]) {
      const { headIndex, activeTid, snap: initial } = buildLongConversation(size);
      const project = createStreamProjector();
      const tailTodoCache = new WeakMap<readonly unknown[], number>();
      let cur = initial as ReturnType<typeof snapshot>;
      // Warm up initial snapshot before streaming starts.
      const base = project(cur);
      const prevGrouped = groupStreamItemsToRowsSplit(base.tail, base.head);
      computeTurnStatesSplit(base.tail, base.head, {
        agentStatus: "running",
        runningTurnIds: base.runningTurnIds,
      });
      latestTurnStartedAtSplit(base.tail, base.head);

      let lastRowCount = 0;
      let stableTailFrames = 0;
      let stableSettledRowFrames = 0;
      for (let f = 0; f < frames; f++) {
        const patch = {
          baseRevision: cur.revision,
          revision: cur.revision + 1,
          epoch: cur.epoch,
          phase: "ready" as const,
          hasOlder: false,
          loadingOlder: false,
          hasNewer: false,
          error: null,
          ops: [{ op: "append" as const, index: headIndex, id: "a-streaming", text: ` tok${f}` }],
        };
        cur = applyTimeline(cur as never, patch as never) as never;
        const st = project(cur, headIndex);
        if (st.tail === base.tail) stableTailFrames += 1;
        const ts = computeTurnStatesSplit(st.tail, st.head, {
          agentStatus: "running",
          runningTurnIds: st.runningTurnIds,
        });
        const grouped = groupStreamItemsToRowsSplit(st.tail, st.head);
        if (grouped[0] === prevGrouped[0]) stableSettledRowFrames += 1;
        const startedAt = latestTurnStartedAtSplit(st.tail, st.head) ?? 0;
        let todos = 0;
        for (let i = st.head.length - 1; i >= 0; i--) {
          const item = st.head[i];
          if (item?.kind === "todo_list") { todos = item.items.length; break; }
        }
        if (todos === 0) {
          const hit = tailTodoCache.get(st.tail);
          if (hit !== undefined) {
            todos = hit;
          } else {
            let found = 0;
            for (let i = st.tail.length - 1; i >= 0; i--) {
              const item = st.tail[i];
              if (item?.kind === "todo_list") { found = item.items.length; break; }
            }
            tailTodoCache.set(st.tail, found);
            todos = found;
          }
        }
        lastRowCount = grouped.length + (ts.get(activeTid)?.isActive ? 1 : 0) + todos + (startedAt > 0 ? 1 : 0);
      }
      expect(stableTailFrames).toBe(frames);
      expect(stableSettledRowFrames).toBe(frames);
      expect(lastRowCount).toBeGreaterThan(0);
    }
  });
});

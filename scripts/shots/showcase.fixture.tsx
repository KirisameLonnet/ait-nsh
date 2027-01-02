// Visual audit showcase fixture: renders each major Ait view over in-memory mock data
// (never connects to any daemon or real provider). Scene is selected via Storage key `shots.scene`.

import { colorScheme, computed, horizontalSizeClass, mount, platform, Scroll, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { PermissionQueuePanel } from "@/approvals";
import { ComposerBar } from "@/composer";
import { fakeComposer } from "@/composer/fake-port";
import {
  type Agent,
  type AgentStreamState,
  AitStoreContext,
  type AitStorePort,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  type DaemonClientPort,
  type DiffResult,
  type FileNodeEntry,
  InteractionContext,
  type InteractionPort,
  type PanelRenderContext,
  PanelRegistryContext,
  type PermissionRequest,
  type PermissionResolutionState,
  type StreamItem,
  type WorkspaceDescriptor,
} from "@/contracts";
import { HostSettingsPortContext, type HostSettingsPort } from "@/contracts/host-settings";
import { AddHostMethodModal, NoHost } from "@/hosts";
import { type BotPort, BotPortContext } from "@/panels/bots";
import { WorkingDiffPanel } from "@/panels/diff";
import { FileEditor } from "@/panels/editor";
import { FileTreePanel, openQuickOpen } from "@/panels/files";
import {
  AccountContext,
  ProvidersPortContext,
  type ProvidersPort,
  SettingsShell,
} from "@/settings";
import { AppShell, registerAllPanels } from "@/shell";
import { AgentStreamView, DraftStreamView, ToolDetailBody } from "@/stream";
import { applyAppearancePreferences, BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { setDockLayout } from "../../src/shell/state";

initThemeBus(BUILTIN_THEME_PRESETS);

const NOW = 1_767_200_000_000;
const HOST_ID = "host-local";
const WKS_ID = "wks-foundation";
const AGENT_ID = "agent-foundation";
const showcaseHostSettings = {
  host: () => ({ online: true, wholeHost: true }),
  supports: () => true,
  restartDaemon: async () => {},
} as unknown as HostSettingsPort;
const showcaseAccount = {
  view: () => ({ userName: "Demo User" }),
  onChange: () => () => {},
} as never;
const showcaseProviders = { supports: () => false } as unknown as ProvidersPort;

const MOCK_WORKSPACES: readonly WorkspaceDescriptor[] = [
  {
    id: WKS_ID,
    serverId: HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "NSH UI Foundation",
    branch: "feat/visual-polish",
    baseBranch: "main",
    path: "/workspace/ait-nsh",
    isolation: "worktree",
    status: "running",
    unread: false,
    pinned: true,
    updatedAt: NOW - 120_000,
    diffStats: {
      additions: 184,
      deletions: 42,
      filesChanged: 9,
      isDirty: true,
      aheadOfOrigin: 2,
      behindOrigin: 0,
    },
    pr: {
      number: 164,
      state: "open",
      url: "https://example.invalid/pr/164",
      checksStatus: "passing",
    },
    labelIds: ["lbl-ui"],
  },
  {
    id: "wks-approvals",
    serverId: HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "Approval queue state machine",
    branch: "fix/approval-phase",
    baseBranch: "main",
    path: "/workspace/ait-nsh-approvals",
    isolation: "worktree",
    status: "needs_input",
    unread: true,
    pinned: false,
    updatedAt: NOW - 300_000,
    diffStats: {
      additions: 63,
      deletions: 19,
      filesChanged: 4,
      isDirty: true,
      aheadOfOrigin: 1,
      behindOrigin: 0,
    },
    labelIds: ["lbl-native"],
  },
  {
    id: "wks-stream",
    serverId: HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "Stream virtualization & search",
    branch: "feat/stream-search",
    baseBranch: "main",
    path: "/workspace/ait-nsh-stream",
    isolation: "worktree",
    status: "attention",
    unread: true,
    pinned: false,
    updatedAt: NOW - 1_800_000,
    labelIds: [],
  },
  {
    id: "wks-ci-fail",
    serverId: HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "Migrate SQLite cache schema",
    branch: "chore/sqlite-v4",
    baseBranch: "main",
    path: "/workspace/ait-nsh-sqlite",
    isolation: "local",
    status: "failed",
    unread: false,
    pinned: false,
    updatedAt: NOW - 3_600_000,
    labelIds: [],
  },
  {
    id: "wks-docs",
    serverId: HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "Typography & spacing audit",
    branch: "docs/spacing-tokens",
    baseBranch: "main",
    path: "/workspace/ait-nsh-docs",
    isolation: "local",
    status: "done",
    unread: false,
    pinned: false,
    updatedAt: NOW - 7_200_000,
    labelIds: ["lbl-ui"],
  },
];

const BLUR_EXTRA_STREAM_ITEMS: readonly StreamItem[] = [
  {
    id: "u0",
    turnId: "turn-0",
    kind: "user_message",
    text: "Compare our progressive blur edge fade against the iOS reference screenshots and make sure text stays visible behind the floating header bubbles and bottom composer.",
    createdAt: NOW - 300_000,
  },
  {
    id: "a0",
    turnId: "turn-0",
    kind: "assistant_message",
    streaming: false,
    elapsedMs: 3120,
    completedAt: NOW - 290_000,
    createdAt: NOW - 293_000,
    markdown: [
      "### Edge convergence notes",
      "",
      "The scroll view now spans the entire viewport from `y = 0` down to the home indicator, while the floating bubbles, capsule strip, and composer sit above it inside transparent `box-none` wrappers.",
      "",
      "1. **Top band**: starts `32pt` below the lowest floating bubble and ramps smoothly to `y = 0` across the status bar.",
      "2. **Bottom band**: starts `40pt` above the capsule row / composer and converges all the way to the bottom edge.",
      "3. **Veil curve**: transparent at the inner edge, ~40% around bubble midline, and ~85% at the screen boundary — never an opaque plateau.",
      "",
      "Scrolling text should stay softly readable as a blurred silhouette between and behind the floating controls without any hard horizontal seam.",
    ].join("\n"),
  },
];

const BLUR_TAIL_STREAM_ITEMS: readonly StreamItem[] = [
  {
    id: "u2",
    turnId: "turn-2",
    kind: "user_message",
    text: "Also verify the desktop composer bottom bar and narrow split-pane behavior after moving the context ring inside the input box.",
    createdAt: NOW - 110_000,
  },
  {
    id: "a2",
    turnId: "turn-2",
    kind: "assistant_message",
    streaming: false,
    elapsedMs: 2850,
    completedAt: NOW - 102_000,
    createdAt: NOW - 105_000,
    markdown: [
      "### Desktop bottom bar alignment",
      "",
      "Removed the floating centered telemetry line under the composer so the input box anchors directly `12pt` above the status bar in both full-width and split panes.",
      "",
      "- **Order**: model + thinking selector, context ring, optional voice control, and send/stop button.",
      "- **Ring behavior**: quiet ring only below `80%`; warning tint + percentage at `80%` and above.",
      "- **Narrow shrink order**: mode label hides first, then model name gently fades while keeping ring, thinking level, and send button always reachable.",
      "",
      "Hovering the ring summarizes tokens, session cost, and remaining quota; pressing opens the full details popover with cache metrics and export controls.",
    ].join("\n"),
  },
];

const RICH_STREAM_ITEMS: readonly StreamItem[] = [
  {
    id: "u1",
    turnId: "turn-1",
    kind: "user_message",
    text: "Audit the surface gate and align spacing tokens across the conversation timeline and turn footer.",
    createdAt: NOW - 180_000,
    rewindScopes: ["conversation", "files", "both"],
    attachments: [
      {
        id: "att-1",
        kind: "file",
        path: "src/theme/surface-gate.ts",
        name: "surface-gate.ts",
        lineStart: 98,
        lineEnd: 132,
      },
    ],
  },
  {
    id: "th1",
    turnId: "turn-1",
    kind: "thought",
    text: "Checking `surface-gate.ts` for Linux flat-crisp rules and verifying `TurnChangesFooter.tsx` spacing against ADR-006.",
    streaming: false,
    elapsedMs: 1420,
    createdAt: NOW - 175_000,
  },
  {
    id: "tc1",
    turnId: "turn-1",
    kind: "tool_call",
    source: "agent",
    toolName: "read_file",
    summary: "Read src/theme/surface-gate.ts",
    status: "done",
    durationMs: 85,
    createdAt: NOW - 170_000,
    detail: {
      kind: "read",
      path: "src/theme/surface-gate.ts",
      language: "typescript",
      lineStart: 95,
      lineEnd: 120,
      content:
        'if (tier === "flat-crisp") {\n  return { tier, class: "glass-none bg-card border border-border" };\n}',
    },
  },
  {
    id: "tc2",
    turnId: "turn-1",
    kind: "tool_call",
    source: "agent",
    toolName: "edit_file",
    summary: "Edited src/stream/TurnChangesFooter.tsx",
    status: "done",
    durationMs: 210,
    createdAt: NOW - 165_000,
    detail: {
      kind: "edit",
      path: "src/stream/TurnChangesFooter.tsx",
      additions: 12,
      deletions: 5,
      patch:
        "@@ -95,4 +95,6 @@\n- <Text class=\"text-xs font-mono text-foreground\">\n+ <Text class=\"text-xs font-mono text-success\">",
    },
  },
  {
    id: "tc3",
    turnId: "turn-1",
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    summary: "Ran node scripts/check-conventions.mjs",
    status: "done",
    durationMs: 640,
    createdAt: NOW - 160_000,
    detail: {
      kind: "shell",
      command: "node scripts/check-conventions.mjs",
      cwd: "/workspace/ait-nsh",
      exitCode: 0,
      output: "Checked 515 files: Rust layout holds; 0 real-time waits.",
    },
  },
  {
    id: "todo1",
    turnId: "turn-1",
    kind: "todo_list",
    createdAt: NOW - 155_000,
    items: [
      { id: "t1", text: "Align status dot contrast in light and dark themes", status: "completed" },
      { id: "t2", text: "Use semantic success color for diff additions", status: "in_progress" },
      { id: "t3", text: "Verify narrow 420px layout spacing", status: "pending" },
    ],
  },
  {
    id: "a1",
    turnId: "turn-1",
    kind: "assistant_message",
    streaming: false,
    elapsedMs: 4280,
    completedAt: NOW - 150_000,
    createdAt: NOW - 154_000,
    markdown: [
      "I inspected the surface gate and timeline footer against **ADR-006**.",
      "",
      "### Summary of adjustments",
      "",
      "- Kept non-Apple chrome strictly flat (`glass-none`) with a single `border-border` hairline.",
      "- Grouped consecutive tool calls into a quiet `overview` summary row.",
      "- Restored semantic diff colors inside the turn changes strip.",
      "",
      "```ts",
      "export function resolveSurfaceTier(os: string, version: string): SurfaceTier {",
      '  if (!isAppleOs(os)) return "flat-crisp";',
      '  return parseMajorOsVersion(version) >= 26 ? "apple-liquid-glass" : "apple-frosted";',
      "}",
      "```",
    ].join("\n"),
    changes: {
      turnId: "turn-1",
      totalAdditions: 28,
      totalDeletions: 9,
      checkpointAvailable: true,
      files: [
        { path: "src/theme/default-theme.json", status: "modified", additions: 10, deletions: 4 },
        { path: "src/stream/TurnChangesFooter.tsx", status: "modified", additions: 12, deletions: 5 },
        { path: "src/ui/surface-frame.tsx", status: "added", additions: 6, deletions: 0 },
      ],
    },
  },
];

const MOCK_PATCH = [
  "diff --git a/src/theme/default-theme.json b/src/theme/default-theme.json",
  "index 1111111..2222222 100644",
  "--- a/src/theme/default-theme.json",
  "+++ b/src/theme/default-theme.json",
  "@@ -18,5 +18,5 @@",
  '       "muted": "#f5f6f8",',
  '-      "muted-foreground": "#717684",',
  '+      "muted-foreground": "#5c6270",',
  '       "accent": "#eff1f5",',
  '       "accent-foreground": "#14161a",',
  '       "destructive": "#dc2626",',
  "diff --git a/src/theme/surface-gate.ts b/src/theme/surface-gate.ts",
  "index 3333333..4444444 100644",
  "--- a/src/theme/surface-gate.ts",
  "+++ b/src/theme/surface-gate.ts",
  "@@ -102,8 +102,8 @@ export function computeFloatingChromeSurface(",
  '   if (tier === "flat-crisp") {',
  "     const bgClass =",
  '       role === "popover"',
  '         ? "bg-popover"',
  '         : role === "sidebar"',
  '-          ? "bg-background"',
  '+          ? "bg-card"',
  '           : "bg-card";',
  "     const borderClass =",
  "diff --git a/src/stream/TurnChangesFooter.tsx b/src/stream/TurnChangesFooter.tsx",
  "index 5555555..6666666 100644",
  "--- a/src/stream/TurnChangesFooter.tsx",
  "+++ b/src/stream/TurnChangesFooter.tsx",
  "@@ -112,6 +112,6 @@ export function TurnChangesCard(props: TurnChangesCardProps) {",
  '             <Text class="text-xs font-mono text-muted-foreground">',
  "               {String(fileCount())}",
  "             </Text>",
  '-            <Text class="text-xs font-mono text-foreground">',
  '+            <Text class="text-xs font-mono text-success">',
  "               {`+${props.changes.totalAdditions}`}",
  "             </Text>",
].join("\n");

const MOCK_DIFF: DiffResult = {
  baseRef: "main",
  headRef: "feat/visual-polish",
  patch: MOCK_PATCH,
  files: [
    { path: "src/theme/default-theme.json", status: "modified", additions: 1, deletions: 1 },
    { path: "src/theme/surface-gate.ts", status: "modified", additions: 1, deletions: 1 },
    { path: "src/stream/TurnChangesFooter.tsx", status: "modified", additions: 1, deletions: 1 },
  ],
};

const MOCK_DIRS: Record<string, readonly FileNodeEntry[]> = {
  "": [
    { path: "src", name: "src", isDir: true },
    { path: "docs", name: "docs", isDir: true },
    { path: "App.tsx", name: "App.tsx", isDir: false, size: 3739 },
    { path: "nsh.json", name: "nsh.json", isDir: false, size: 1669 },
    { path: "package.json", name: "package.json", isDir: false, size: 507 },
  ],
  src: [
    { path: "src/theme", name: "theme", isDir: true },
    { path: "src/ui", name: "ui", isDir: true },
    { path: "src/stream", name: "stream", isDir: true },
    { path: "src/approvals", name: "approvals", isDir: true },
    { path: "src/settings", name: "settings", isDir: true },
  ],
  "src/theme": [
    { path: "src/theme/default-theme.json", name: "default-theme.json", isDir: false, size: 3120 },
    { path: "src/theme/surface-gate.ts", name: "surface-gate.ts", isDir: false, size: 6840 },
    { path: "src/theme/theme-bus.ts", name: "theme-bus.ts", isDir: false, size: 9420 },
  ],
  "src/ui": [
    { path: "src/ui/icons.ts", name: "icons.ts", isDir: false, size: 4210 },
    { path: "src/ui/surface-frame.tsx", name: "surface-frame.tsx", isDir: false, size: 5380 },
    { path: "src/ui/questionnaire.tsx", name: "questionnaire.tsx", isDir: false, size: 4120 },
  ],
};

const MOCK_FILE_CONTENT = [
  'import type { BackdropMaterial, MacOsBackdrop, ViewStyle } from "nsh";',
  'import { colorScheme, platform } from "nsh";',
  "",
  'export type SurfaceTier = "apple-liquid-glass" | "apple-frosted" | "flat-crisp";',
  "",
  "export function parseMajorOsVersion(version: string): number {",
  "  const match = /^(\\d+)/.exec(version.trim());",
  "  return match ? Number.parseInt(match[1], 10) : 0;",
  "}",
  "",
  "export function isAppleOs(os: string): boolean {",
  '  return os === "macos" || os === "ios";',
  "}",
  "",
  "export function resolveSurfaceTier(os: string, version: string): SurfaceTier {",
  '  if (!isAppleOs(os)) return "flat-crisp";',
  '  return parseMajorOsVersion(version) >= 26 ? "apple-liquid-glass" : "apple-frosted";',
  "}",
  "",
  "// Non-Apple platforms render crisp 1px borders with zero blur overhead.",
  "export const SURFACE_TIER: SurfaceTier = resolveSurfaceTier(platform.os, platform.version);",
  "",
].join("\n");

const PERMISSION_NORMAL: PermissionRequest = {
  id: "perm-shell",
  agentId: AGENT_ID,
  kind: "tool",
  title: "Bash",
  reason: "Fixture safety check",
  createdAt: NOW - 15_000,
  cwd: "/workspace/ait-nsh",
  phase: "open",
  toolDetail: {
    kind: "unknown",
    rawName: "Bash",
    fields: {
      input: { command: "node scripts/check-conventions.mjs && nsh test src/stream" },
      output: undefined,
    },
  },
  options: [
    { id: "allow_once", label: "Allow once", emphasis: "primary", payload: { behavior: "allow" } },
    { id: "deny", label: "Deny", emphasis: "outline", payload: { behavior: "deny" } },
  ],
};

const PERMISSION_ELEVATED: PermissionRequest = {
  id: "perm-elevated",
  agentId: AGENT_ID,
  kind: "commandExecution",
  title: "Reset worktree index",
  reason: "Discard untracked temporary files outside the default sandbox.",
  createdAt: NOW - 10_000,
  cwd: "/workspace/ait-nsh",
  bypassSafetyCheck: true,
  phase: "open",
  toolDetail: {
    kind: "shell",
    command: "git clean -fd target/shots",
    cwd: "/workspace/ait-nsh",
  },
  options: [
    { id: "allow", label: "Allow elevated", emphasis: "destructive", payload: { behavior: "allow" } },
    { id: "deny", label: "Deny", emphasis: "ghost", payload: { behavior: "deny" } },
  ],
};

const PERMISSION_PLAN: PermissionRequest = {
  id: "perm-plan",
  agentId: AGENT_ID,
  kind: "plan",
  title: "Visual polish implementation plan",
  reason: "Review the proposed theme and layout adjustments before editing.",
  createdAt: NOW - 5_000,
  planStatus: "pending",
  phase: "open",
  planMarkdown: [
    "### Goals",
    "",
    "1. Align status and diff semantic colors across light and dark modes.",
    "2. Ensure consistent `py-2` vertical rhythm in sidebar, settings, and task cards.",
    "3. Prevent toolbar crowding and button clipping at `420px` narrow width.",
    "",
    "### Scope",
    "",
    "- `src/theme/default-theme.json`",
    "- `src/ui/` shared frames and icons",
    "- `src/stream/`, `src/approvals/`, `src/settings/`, `src/taskboard/`",
  ].join("\n"),
  options: [
    { id: "implement", label: "Implement plan", emphasis: "primary", payload: { behavior: "allow" } },
    { id: "deny", label: "Deny", emphasis: "ghost", payload: { behavior: "deny" } },
  ],
};

const PERMISSION_QUESTION: PermissionRequest = {
  id: "perm-question",
  agentId: AGENT_ID,
  kind: "question",
  title: "Clarify visual direction",
  reason: "Choose the default density and border contrast before applying changes.",
  createdAt: NOW - 3_000,
  phase: "open",
  options: [],
};

function createQuestionInteraction(): InteractionPort {
  const composers = new Map<string, ReturnType<typeof fakeComposer>>();
  const composer = (id: string) => {
    let found = composers.get(id);
    if (!found) {
      found = fakeComposer(() => {}, () => "queue");
      composers.set(id, found);
    }
    return found;
  };
  const state = signal<{ index: number; selected: number; other: string; phase: PermissionResolutionState }>({
    index: 0,
    selected: 0,
    other: "",
    phase: "open",
  });
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };
  const view = () => {
    const s = state();
    return {
      requestId: "perm-question",
      index: s.index,
      questions: [
        {
          name: "Density",
          header: "Density",
          question: "Which default spacing density should non-chat chrome use?",
          options: [
            {
              label: "Quiet & airy (Recommended)",
              description: "Generous breathing room, single-line rows, progressive disclosure.",
              selected: s.selected === 0,
            },
            {
              label: "Balanced compact",
              description: "Slightly tighter row padding while keeping metadata hidden.",
              selected: s.selected === 1,
            },
          ],
          multiSelect: false,
          allowOther: true,
          allowEmpty: false,
          multiline: false,
          placeholder: "Describe a custom preference...",
          otherText: s.other,
          answered: true,
        },
        {
          name: "Contrast",
          header: "Contrast",
          question: "How prominent should hairline dividers be?",
          options: [
            { label: "Subtle hairline", description: "Soft border separating surfaces.", selected: true },
            { label: "Crisp 1px", description: "Higher definition on flat displays.", selected: false },
          ],
          multiSelect: false,
          allowOther: false,
          allowEmpty: false,
          multiline: false,
          placeholder: null,
          otherText: "",
          answered: true,
        },
      ],
      canGoBack: s.index > 0,
      canGoNext: true,
      isLast: s.index === 1,
      dismissLabel: "Dismiss",
      phase: s.phase,
      error: null,
    };
  };
  const flow = {
    view,
    onChange(listener: (v: ReturnType<typeof view>) => void) {
      const cb = () => listener(view());
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    toggle(_name: string, idx: number) {
      state.update((s) => ({ ...s, selected: idx }));
      notify();
    },
    setOther(_name: string, text: string) {
      state.update((s) => ({ ...s, other: text }));
      notify();
    },
    goTo(idx: number) {
      state.update((s) => ({ ...s, index: idx }));
      notify();
    },
    async next() {
      state.update((s) => ({ ...s, index: Math.min(1, s.index + 1) }));
      notify();
    },
    async dismiss() {},
  };
  return {
    composer,
    draft: (_serverId, draftId) => composer(draftId),
    createFromDraft: async () => "shot-agent",
    attachment: async () => null,
    session: () => ({ question: () => flow }),
    follow: () => {
      let following = true;
      let serial = 0;
      const snapshot = (scroll = false) => ({
        following,
        showJump: !following,
        wantsOlder: false,
        scroll: scroll ? { serial: ++serial, animated: false } : null,
      });
      return {
        view: () => snapshot(false),
        request: () => {
          following = true;
          return snapshot(true);
        },
        scrolled: (e: { offset: number; viewport: number; content: number }) => {
          const dist = e.content - e.offset - e.viewport;
          following = dist <= 48;
          return snapshot(false);
        },
        resized: () => snapshot(false),
        release: () => {
          following = false;
          return snapshot(false);
        },
        setHistory: () => snapshot(false),
      };
    },
  } as unknown as InteractionPort;
}

function createShowcasePorts(sceneName: string) {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();

  // "running" / "blur": a busy turn with all three capsules, a nearly full window and a branded provider.
  const running = sceneName === "running" || sceneName === "blur";
  const tabCount = sceneName.startsWith("tabs-") ? Number(sceneName.slice(5)) : 0;
  const shellScene = sceneName === "shell" || running || sceneName === "split" || tabCount > 0;
  const sceneWorkspaces =
    sceneName === "empty-nohost" || sceneName === "empty-noworkspace"
      ? []
      : sceneName === "blur"
        ? [
            ...MOCK_WORKSPACES,
            ...Array.from({ length: 12 }, (_, index) => ({
              ...MOCK_WORKSPACES[0]!,
              id: `blur-workspace-${index + 1}`,
              title: `Scroll sample workspace ${index + 1}`,
              pinned: false,
              unread: index % 3 === 0,
            })),
          ]
        : MOCK_WORKSPACES;

  const agent: Agent = {
    ...baseStore.agentById(AGENT_ID)!,
    title: "UI Foundation Bootstrap",
    status: "idle",
    promptSuggestion: "Run the screenshot suite and verify dark/light contrast",
    ...(running
      ? {
          status: "running" as const,
          providerId: "claude",
          modelId: "claude-sonnet-4-6",
          thinkingOptionId: "high",
          contextUsage: { usedTokens: 168_000, maxTokens: 200_000, percent: 84, costUsd: 1.27 },
          subagents: [1, 2].map((n) => ({
            id: `sub-${n}`,
            parentAgentId: AGENT_ID,
            kind: "ait" as const,
            title: `Worker ${n}`,
            status: "running" as const,
            updatedAt: NOW,
          })),
        }
      : {}),
  };

  const emptyStream: AgentStreamState = { tail: [], head: [], hasOlder: false };
  const richStream: AgentStreamState = {
    tail:
      sceneName === "blur"
        ? [...BLUR_EXTRA_STREAM_ITEMS, ...RICH_STREAM_ITEMS, ...BLUR_TAIL_STREAM_ITEMS]
        : RICH_STREAM_ITEMS,
    head: [],
    hasOlder: true,
  };

  const permissionsForScene = (): readonly PermissionRequest[] => {
    if (sceneName === "approvals-perm") return [PERMISSION_NORMAL, PERMISSION_ELEVATED];
    if (sceneName === "approvals-plan") return [PERMISSION_PLAN];
    if (sceneName === "approvals-question") return [PERMISSION_QUESTION];
    return [];
  };

  if (sceneName === "diff") {
    baseStore.addReviewCommentDraft(
      WKS_ID,
      {
        id: "rc-demo-1",
        serverId: HOST_ID,
        path: "src/theme/surface-gate.ts",
        line: 108,
        side: "new",
        body: "Keep sidebar flat-crisp background distinct from the reading canvas.",
        contextLines: ['+          ? "bg-card"'],
        compare: { mode: "working", baseRef: undefined, headRef: "feat/visual-polish", ignoreWhitespace: false },
        createdAt: NOW - 60_000,
      },
      HOST_ID,
    );
  }

  const store: AitStorePort = {
    ...baseStore,
    providers: (serverId) =>
      baseStore.providers(serverId).map((p) => (p.id === "anthropic" ? { ...p, id: "claude" } : p)),
    queuedMessages: (id, sid) =>
      running && id === AGENT_ID
        ? [1, 2].map((n) => ({ id: `q${n}`, text: `Queued message ${n}`, attachments: [] }))
        : baseStore.queuedMessages(id, sid),
    hosts: () => (sceneName === "empty-nohost" ? [] : baseStore.hosts()),
    workspaces: () => sceneWorkspaces,
    workspaceById: (id, sid) =>
      sceneWorkspaces.find((w) => w.id === id && (!sid || w.serverId === sid)),
    activeWorkspaceId: () => (sceneName === "empty-noworkspace" ? null : baseStore.activeWorkspaceId()),
    activeWorkspace: () =>
      sceneName === "empty-noworkspace"
        ? undefined
        : sceneWorkspaces.find((w) => w.id === baseStore.activeWorkspaceId()),
    agentById: (id) => (id === AGENT_ID ? agent : baseStore.agentById(id)),
    agentsForWorkspace: (wid, sid) =>
      wid === WKS_ID ? [agent] : baseStore.agentsForWorkspace(wid, sid),
    streamForAgent: (id) => {
      if (sceneName === "empty-stream") return emptyStream;
      if (id === AGENT_ID) return richStream;
      return baseStore.streamForAgent(id);
    },
    pendingPermissions: (id) => (id === AGENT_ID ? permissionsForScene() : []),
  };

  const daemon: DaemonClientPort = {
    ...baseDaemon,
    forServer: () => daemon,
    async getDiff() {
      return MOCK_DIFF;
    },
    async listDirectory(_wid, dir) {
      return MOCK_DIRS[dir ?? ""] ?? [];
    },
    async suggestPaths() {
      return [
        "src/theme/default-theme.json",
        "src/theme/surface-gate.ts",
        "src/stream/TurnChangesFooter.tsx",
        "src/ui/surface-frame.tsx",
      ];
    },
    async readFile() {
      return { content: MOCK_FILE_CONTENT, revision: "rev-1", modifiedAt: NOW };
    },
  };

  const commands = createCommandRegistry();
  const panels = createPanelRegistry();
  registerAllPanels(panels);
  const bots = {
    host: () => ({ online: true, canManage: true, features: [] }),
    onProviders: () => () => {},
  } as unknown as BotPort;
  const interaction = createQuestionInteraction();

  // Open a second tab in the shell scene so tab bar spacing & active/inactive states show clearly.
  if (shellScene) {
    store.openWorkspaceTarget({ kind: "working_diff" }, "center");
    store.openWorkspaceTarget({ kind: "files" }, "right");
    for (let n = 2; n < tabCount; n++) {
      store.openWorkspaceTarget({ kind: "file", path: `src/theme/surface-gate-${n}.ts` }, "center");
    }
    if (tabCount === 1) {
      for (const panel of store.openPanels(WKS_ID, HOST_ID)) {
        if (panel.target.kind !== "agent") store.closeWorkspacePanel(WKS_ID, panel.panelId, HOST_ID);
      }
    }
    store.selectWorkspacePanel(WKS_ID, "panel-agent-foundation", HOST_ID);
  }
  if (sceneName === "split") {
    const ids = store.openPanels(WKS_ID, HOST_ID).filter((p) => p.zone === "center").map((p) => p.panelId);
    setDockLayout(
      WKS_ID,
      {
        center: {
          type: "split",
          axis: "horizontal",
          children: [
            { type: "tabs", panels: ids.slice(0, 1), activeIndex: 0 },
            { type: "tabs", panels: ids.slice(1), activeIndex: 0 },
          ],
        },
      },
      HOST_ID,
    );
  }

  return { store, daemon, commands, panels, bots, interaction };
}

function FilesShowcase() {
  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const filesCtx: PanelRenderContext = {
    panelId: "shot-files",
    serverId: HOST_ID,
    workspaceId: WKS_ID,
    zone: "right",
    target: { kind: "files" },
    openTarget: () => {},
    closeSelf: () => {},
  };

  return (
    <If
      when={isCompact()}
      else={
        <View class="min-h-0 flex-1 flex-row bg-background">
          <View class="w-64 border-r border-border">
            <FileTreePanel ctx={filesCtx} />
          </View>
          <View class="min-h-0 min-w-0 flex-1">
            <FileEditor workspaceId={WKS_ID} path="src/theme/surface-gate.ts" lineStart={15} />
          </View>
        </View>
      }
    >
      <View class="min-h-0 flex-1 flex-col bg-background">
        <View class="h-56 border-b border-border">
          <FileTreePanel ctx={filesCtx} />
        </View>
        <View class="min-h-0 flex-1">
          <FileEditor workspaceId={WKS_ID} path="src/theme/surface-gate.ts" lineStart={15} />
        </View>
      </View>
    </If>
  );
}

function SceneView(props: { readonly scene: string }) {
  const ports = createShowcasePorts(props.scene);
  const diffCtx: PanelRenderContext = {
    panelId: "shot-diff",
    serverId: HOST_ID,
    workspaceId: WKS_ID,
    zone: "center",
    target: { kind: "working_diff" },
    openTarget: () => {},
    closeSelf: () => {},
  };

  if (props.scene === "overlays-quickopen") {
    queueMicrotask(() => openQuickOpen());
  }

  return (
    <AitStoreContext.Provider value={ports.store}>
      <DaemonClientContext.Provider value={ports.daemon}>
        <CommandRegistryContext.Provider value={ports.commands}>
          <PanelRegistryContext.Provider value={ports.panels}>
            <BotPortContext.Provider value={ports.bots}>
              <InteractionContext.Provider value={ports.interaction}>
                <HostSettingsPortContext.Provider value={showcaseHostSettings}>
                  <AccountContext.Provider value={showcaseAccount}>
                  <ProvidersPortContext.Provider value={showcaseProviders}>
                  <View
                    testID={`scene-${props.scene}`}
                    class={`min-h-0 flex-1 ${/^(shell|running|split|tabs-|overlays-quickopen)/.test(props.scene) ? "bg-transparent" : "bg-background"}`}
                    style={{
                      backgroundColor:
                        props.scene === "blur"
                          ? colorScheme() === "dark"
                            ? "rgba(24, 24, 27, 0.66)"
                            : "rgba(255, 255, 255, 0.66)"
                          : undefined,
                    }}
                  >
                  <If
                    when={/^(shell|running|blur|split|tabs-|overlays-quickopen)/.test(props.scene)}
                  >
                    <AppShell />
                  </If>
                  <If when={props.scene === "stream" || props.scene === "empty-stream"}>
                    <AgentStreamView
                      agentId={AGENT_ID}
                      serverId={HOST_ID}
                      workspaceId={WKS_ID}
                      renderComposer={(slot) => (
                        <ComposerBar
                          agentId={slot.agentId}
                          draftId={slot.draftId}
                          serverId={slot.serverId}
                          workspaceId={slot.workspaceId}
                        />
                      )}
                    />
                  </If>
                  <If
                    when={
                      props.scene === "approvals-perm" ||
                      props.scene === "approvals-plan" ||
                      props.scene === "approvals-question"
                    }
                  >
                    <Scroll class="flex-1 bg-background" contentStyle={{ padding: 20 }}>
                      <View class="w-full max-w-[780px] self-center">
                        <PermissionQueuePanel
                          agentId={AGENT_ID}
                          renderToolDetail={(detail) => (
                            <ToolDetailBody detail={detail} maxHeight={200} hideHeader />
                          )}
                        />
                      </View>
                    </Scroll>
                  </If>
                  <If when={props.scene === "diff"}>
                    <WorkingDiffPanel ctx={diffCtx} />
                  </If>
                  <If when={props.scene === "files"}>
                    <FilesShowcase />
                  </If>
                  <If when={props.scene === "settings"}>
                    <SettingsShell initialSection="general" initialServerId={HOST_ID} />
                  </If>
                  <If when={props.scene === "settings-appearance"}>
                    <SettingsShell initialSection="appearance" initialServerId={HOST_ID} />
                  </If>
                  <If when={props.scene === "settings-host"}>
                    <SettingsShell initialSection="host" initialServerId={HOST_ID} />
                  </If>
                  <If when={props.scene === "overlays-dialog"}>
                    <View class="flex-1 bg-background">
                      <AppShell />
                      <AddHostMethodModal open onOpenChange={() => {}} />
                    </View>
                  </If>
                  <If when={props.scene === "empty-nohost"}>
                    <NoHost />
                  </If>
                  <If when={props.scene === "empty-draft"}>
                    <DraftStreamView
                      draftId="draft-shot"
                      serverId={HOST_ID}
                      workspaceId={WKS_ID}
                      openTarget={() => {}}
                      renderComposer={(slot) => (
                        <ComposerBar
                          agentId={slot.agentId}
                          draftId={slot.draftId}
                          serverId={slot.serverId}
                          workspaceId={slot.workspaceId}
                        />
                      )}
                    />
                  </If>
                  <If when={props.scene === "empty-noworkspace"}>
                    <AppShell />
                  </If>
                  </View>
                  </ProvidersPortContext.Provider>
                  </AccountContext.Provider>
                </HostSettingsPortContext.Provider>
              </InteractionContext.Provider>
            </BotPortContext.Provider>
          </PanelRegistryContext.Provider>
        </CommandRegistryContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

const activeScene = signal<string | null>(null);
void Promise.all([
  Storage.getItem("shots.scene"),
  Storage.getItem("shots.autoScale"),
]).then(([sceneVal, scaleRaw]) => {
  const scale = scaleRaw ? Number(scaleRaw) : Number.NaN;
  if (Number.isFinite(scale) && scale > 0) {
    applyAppearancePreferences({ uiDensity: "auto", autoDisplayScale: scale });
  }
  activeScene.set(sceneVal || (platform.os === "web" ? "blur" : "shell"));
});

mount(() => (
  <Window id="main">
    {() => (
      <View class="flex-1 bg-transparent">
        <If when={activeScene()} else={<Text class="text-xs text-muted-foreground">Loading…</Text>}>
          {(scene) => <SceneView scene={scene()} />}
        </If>
      </View>
    )}
  </Window>
));

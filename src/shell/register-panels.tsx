// Registers every UI shard's panels into a `PanelRegistryPort` before first render.
// Imports view directories strictly through their `index.ts` (ADR-002).

import { type JSX } from "nsh";

import {
  type AgentComposerSlotProps,
  type PanelRegistration,
  type PanelRegistryPort,
} from "@/contracts";
import { ComposerBar } from "@/composer";
import { notificationsPanelRegistration } from "@/notifications";
import { botPanelRegistration, botsPanelRegistration } from "@/panels/bots";
import {
  browserPanelRegistration,
  requestBrowserElementPick,
} from "@/panels/browser";
import {
  changesTreePanelRegistration,
  commitDiffPanelRegistration,
  pullRequestPanelRegistration,
  turnFileDiffPanelRegistration,
  workingDiffPanelRegistration,
} from "@/panels/diff";
import { filePanelRegistration } from "@/panels/editor";
import { filesPanelRegistration } from "@/panels/files";
import { notebookPanelRegistration } from "@/panels/notebook";
import { setupPanelRegistration } from "@/panels/setup";
import { terminalPanelRegistration } from "@/panels/terminal";
import { schedulePanelRegistration } from "@/schedules";
import { settingsPanelRegistration } from "@/settings";
import { SharedWithMePage } from "@/sharing";
import { sessionsPanelRegistration } from "@/sidebar";
import { createStreamPanelRegistrations } from "@/stream";
import { TaskBoardView } from "@/taskboard";
import type { VoiceControlsPort } from "@/voice";

export interface RegisterAllPanelsOptions {
  /** Optional voice controller; falls back to `VoiceControlsContext()` inside `ComposerBar`. */
  readonly voice?: VoiceControlsPort;
  /** Optional native Mermaid SVG renderer supplied by Wave 3 `src/runtime/` (`ait-heavy-render`). */
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
  /** Optional extra or replacement registrations (e.g. runtime-specialized panels). */
  readonly extraRegistrations?: readonly PanelRegistration[];
}

export const taskboardPanelRegistration: PanelRegistration<"taskboard"> = {
  kind: "taskboard",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Task Board",
  render: (ctx) => <TaskBoardView onNavigate={ctx.closeSelf} />,
};

export const sharingPanelRegistration: PanelRegistration<"sharing"> = {
  kind: "sharing",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Shared",
  render: () => <SharedWithMePage />,
};

function renderBoundComposer(
  slot: AgentComposerSlotProps,
  voice: VoiceControlsPort | undefined,
): JSX.Element {
  return (
    <ComposerBar
      agentId={slot.agentId}
      draftId={slot.draftId}
      serverId={slot.serverId}
      workspaceId={slot.workspaceId}
      draftSeed={slot.draftSeed}
      clearDraftSeed={slot.clearDraftSeed}
      openBtw={slot.openBtw}
      onAgentCreated={slot.onAgentCreated}
      onSent={slot.onSent}
      onBoxHeight={slot.onBoxHeight}
      voice={voice}
      onPickBrowserElement={() => {
        const targetId = slot.agentId ?? slot.draftId;
        if (slot.serverId && slot.workspaceId && targetId) {
          requestBrowserElementPick(slot.serverId, slot.workspaceId, targetId);
          slot.openTarget?.({ kind: "browser", browserId: `browser-${slot.workspaceId}` }, "right");
        }
      }}
    />
  );
}

/**
 * Registers all built-in panels (Shards B–F + Task Board + Workspace Bots) synchronously.
 * Safe to invoke before first mount in both `App.tsx` and Wave 3 `src/runtime/`.
 */
export function registerAllPanels(
  registry: PanelRegistryPort,
  options?: RegisterAllPanelsOptions,
): PanelRegistryPort {
  // Shard B: Settings & Schedules
  registry.register(settingsPanelRegistration);
  registry.register(schedulePanelRegistration);

  // Shard C + Shard D: Stream timeline panels wired to ComposerBar
  const streamRegs = createStreamPanelRegistrations({
    renderComposer: (slot) => renderBoundComposer(slot, options?.voice),
    renderMermaidSvg: options?.renderMermaidSvg,
  });
  for (const reg of Object.values(streamRegs)) {
    registry.register(reg);
  }

  // Shard E: Terminal, Diff, Changes, PR, Editor, Files, Notepad
  registry.register(terminalPanelRegistration);
  registry.register(workingDiffPanelRegistration);
  registry.register(commitDiffPanelRegistration);
  registry.register(turnFileDiffPanelRegistration);
  registry.register(changesTreePanelRegistration);
  registry.register(pullRequestPanelRegistration);
  registry.register(filePanelRegistration);
  registry.register(filesPanelRegistration);
  registry.register(notebookPanelRegistration);
  registry.register(setupPanelRegistration);

  // Shard F: Embedded Session Browser
  registry.register(browserPanelRegistration);

  // W2-G2: Cross-host Task Board, History, Shared & Workspace Bots
  registry.register(taskboardPanelRegistration);
  registry.register(sessionsPanelRegistration);
  registry.register(sharingPanelRegistration);
  registry.register(botsPanelRegistration);
  registry.register(botPanelRegistration);
  registry.register(notificationsPanelRegistration);

  // Extensible runtime hooks (may append or replace any registration)
  if (options?.extraRegistrations) {
    for (const reg of options.extraRegistrations) {
      registry.register(reg);
    }
  }

  return registry;
}

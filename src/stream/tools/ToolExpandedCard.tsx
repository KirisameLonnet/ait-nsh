// Registry-driven dispatcher from `model.card` to the matching expanded tool card component.
// Adding a new Ait tool card requires only a registry entry, zero scattered `if` chains.

import type { JSX } from "nsh";

import { ToolDetailBody } from "../ToolDetailViews";
import {
  AgentLaunchCard,
  AgentListCard,
  BrowserToolCard,
  GenericToolCard,
  ScheduleToolCard,
  TerminalToolCard,
  WorkspaceToolCard,
  type ToolCardRenderProps,
} from "./AitToolCards";
import type { ToolCardKind } from "./registry";
import { ToolCardShell } from "./ToolCardPrimitives";

type StructuredCardRenderer = (props: ToolCardRenderProps) => JSX.Element;

const STRUCTURED_CARD_RENDERERS: Partial<Record<ToolCardKind, StructuredCardRenderer>> = {
  ait_agent_launch: AgentLaunchCard,
  ait_agent_list: AgentListCard,
  ait_workspace: WorkspaceToolCard,
  ait_terminal: TerminalToolCard,
  ait_schedule: ScheduleToolCard,
  ait_browser: BrowserToolCard,
  generic: GenericToolCard,
};

/**
 * Renders the expanded card beneath a tool row.
 * - Unknown / Ait MCP / third-party MCP tools dispatch through `STRUCTURED_CARD_RENDERERS`.
 * - Typed built-in tools (`shell`, `edit`, `write`, `read`, `search`, `fetch`, etc.) reuse `ToolDetailBody`
 *   inside the same borderless soft-surface card shell.
 */
export function ToolExpandedCard(props: ToolCardRenderProps) {
  const renderer = STRUCTURED_CARD_RENDERERS[props.model.card];
  if (renderer && props.tool.detail.kind === "unknown") {
    return renderer(props);
  }
  return (
    <ToolCardShell testID={props.testID}>
      <ToolDetailBody
        detail={props.tool.detail}
        agentId={props.agentId}
        onOpenTarget={props.onOpenTarget}
        maxHeight={360}
        embedded
        pathTruncated={props.pathTruncated}
      />
    </ToolCardShell>
  );
}

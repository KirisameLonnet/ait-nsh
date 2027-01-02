import { computed } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type DiffMode,
  type PanelRegistration,
  type PanelRenderContext,
  type ReviewCompareContext,
} from "@/contracts";
import { baseName, isReadOnly } from "@/panels/files";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/ui";

import { DiffSurface } from "./DiffSurface";
import { GitActionsMenu } from "./GitActionsMenu";
import { createDiffResource } from "./resource";
import { diffFocus, diffPrefs, updateDiffPrefs } from "./state";

const MODES: readonly { value: DiffMode; label: string }[] = [
  { value: "all", label: "All" },
  { value: "uncommitted", label: "Uncommitted" },
  { value: "base", label: "Committed" },
];

/** The comparison in view, as one quiet menu button. */
export function DiffModePicker(props: { workspaceId: string }) {
  const current = () => MODES.find((item) => item.value === diffPrefs(props.workspaceId).mode)?.label ?? "";
  return (
    <Menu>
      <MenuTrigger size="sm" variant="ghost">
        {current()}
      </MenuTrigger>
      <MenuContent>
        <MenuRadioGroup
          value={diffPrefs(props.workspaceId).mode}
          onValueChange={(value) => {
            const mode = MODES.find((item) => item.value === value)?.value;
            if (mode) updateDiffPrefs(props.workspaceId, { mode });
          }}
        >
          <Each of={MODES} key={(item) => item.value}>
            {(item, index) => (
              <>
                <If when={index() > 0}>
                  <MenuSeparator />
                </If>
                <MenuRadioItem value={item().value}>{item().label}</MenuRadioItem>
              </>
            )}
          </Each>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

export function WorkingDiffPanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const workspaceId = () => props.ctx.workspaceId;
  const workspace = computed(() => store.workspaces().find((item) => item.id === workspaceId()));
  const prefs = () => diffPrefs(workspaceId());

  const data = createDiffResource(
    workspaceId,
    () => `${prefs().mode}|${prefs().ignoreWhitespace}`,
    () => daemon.getDiff(workspaceId(), prefs().mode, { ignoreWhitespace: prefs().ignoreWhitespace }),
  );

  const writable = () => !isReadOnly(store, workspaceId(), "checkout.discard_changes.request");
  const focus = () => {
    const requested = diffFocus(workspaceId());
    if (requested) return requested;
    const target = props.ctx.target;
    return target.kind === "working_diff" && target.focusPath ? { path: target.focusPath } : undefined;
  };

  const compare = computed<ReviewCompareContext>(() => {
    const mode = prefs().mode;
    return {
      mode: mode === "uncommitted" ? "working" : "branch",
      baseRef:
        data()?.baseRef ??
        (mode === "all" ? "all" : mode === "base" ? workspace()?.baseBranch : undefined),
      headRef: data()?.headRef ?? workspace()?.branch,
      ignoreWhitespace: prefs().ignoreWhitespace,
    };
  });

  return (
    <DiffSurface
      ctx={props.ctx}
      data={data}
      compare={compare()}
      focus={focus()}
      discardable={prefs().mode === "uncommitted" && writable()}
      emptyLabel={prefs().mode === "uncommitted" ? "No uncommitted changes" : "No changes"}
      toolbarStart={<DiffModePicker workspaceId={workspaceId()} />}
      toolbarEnd={<GitActionsMenu workspaceId={workspaceId()} />}
    />
  );
}

export function CommitDiffPanel(props: { ctx: PanelRenderContext }) {
  const daemon = DaemonClientContext();
  const sha = () => (props.ctx.target.kind === "commit_diff" ? props.ctx.target.sha : "");
  const data = createDiffResource(
    () => props.ctx.workspaceId,
    sha,
    () => daemon.getCommitDiff(props.ctx.workspaceId, sha()),
  );
  const compare = computed<ReviewCompareContext>(() => ({
    mode: "commit",
    baseRef: sha(),
    ignoreWhitespace: diffPrefs(props.ctx.workspaceId).ignoreWhitespace,
  }));
  return (
    <DiffSurface
      ctx={props.ctx}
      data={data}
      compare={compare()}
      emptyLabel="This commit changes no files"
    />
  );
}

export function TurnFileDiffPanel(props: { ctx: PanelRenderContext }) {
  const daemon = DaemonClientContext();
  const turn = () => (props.ctx.target.kind === "turn_file_diff" ? props.ctx.target : undefined);
  const data = createDiffResource(
    () => props.ctx.workspaceId,
    () => `${turn()?.turnId}|${turn()?.path}`,
    () => daemon.getTurnDiff(props.ctx.workspaceId, turn()?.turnId ?? "", turn()?.path, turn()?.agentId),
  );
  const compare = computed<ReviewCompareContext>(() => ({
    mode: "turn",
    baseRef: turn()?.turnId ?? "",
    agentId: turn()?.agentId,
    ignoreWhitespace: diffPrefs(props.ctx.workspaceId).ignoreWhitespace,
  }));
  return (
    <DiffSurface
      ctx={props.ctx}
      data={data}
      compare={compare()}
      emptyLabel="No changes to this file in the turn"
    />
  );
}

export const workingDiffPanelRegistration: PanelRegistration<"working_diff"> = {
  kind: "working_diff",
  allowedZones: ["center", "right"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Changes",
  render: (ctx) => <WorkingDiffPanel ctx={ctx} />,
};

export const commitDiffPanelRegistration: PanelRegistration<"commit_diff"> = {
  kind: "commit_diff",
  allowedZones: ["center", "right"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: (ctx) => (ctx.target.kind === "commit_diff" ? `Commit ${ctx.target.sha.slice(0, 7)}` : "Commit"),
  render: (ctx) => <CommitDiffPanel ctx={ctx} />,
};

export const turnFileDiffPanelRegistration: PanelRegistration<"turn_file_diff"> = {
  kind: "turn_file_diff",
  allowedZones: ["center", "right"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: (ctx) => (ctx.target.kind === "turn_file_diff" ? baseName(ctx.target.path) : "Turn changes"),
  render: (ctx) => <TurnFileDiffPanel ctx={ctx} />,
};

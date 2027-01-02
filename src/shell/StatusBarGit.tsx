// Unified Git status bar group and popover card.
// Shares the exact action model, write-once locking, and dialogs with Changes panel's GitActionsMenu.

import { computed, openUrl, signal, Text, token, View } from "nsh";

import type { GitActionKind, WorkspacePrBadge } from "@/contracts";
import {
  autoMergeLabel,
  createGitActionController,
  GIT_ACTION_LABELS,
  MERGE_METHODS,
  selectedMergeMethod,
  setSelectedMergeMethod,
} from "@/panels/diff";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Button,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  Icon,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  tooltipBubble,
} from "@/ui";

export interface StatusBarGitProps {
  readonly workspaceId: string;
  readonly showBranch: boolean;
  readonly showSync: boolean;
  readonly showDiff: boolean;
  readonly showPr: boolean;
  readonly branchMaxWidth: number;
  readonly onOpenChanges: () => void;
}

function prStateLabel(pr: WorkspacePrBadge): string {
  const base =
    pr.state === "draft"
      ? "Draft"
      : pr.state === "merged"
        ? "Merged"
        : pr.state === "closed"
          ? "Closed"
          : "Open";
  if (pr.checksStatus === "passing") return `${base} · Checks passing`;
  if (pr.checksStatus === "failing") return `${base} · Checks failing`;
  if (pr.checksStatus === "pending") return `${base} · Checks pending`;
  return base;
}

export function StatusBarGit(props: StatusBarGitProps) {
  const open = signal(false);
  const more = signal(false);
  const ctrl = createGitActionController(() => props.workspaceId);

  const workspace = ctrl.workspace;
  const model = ctrl.model;
  const ahead = computed(() => workspace()?.diffStats?.aheadOfOrigin ?? 0);
  const behind = computed(() => workspace()?.diffStats?.behindOrigin ?? 0);
  const hasDiff = computed(() => {
    const d = workspace()?.diffStats;
    return Boolean(d && (d.additions > 0 || d.deletions > 0));
  });

  const hasVisibleTriggerPart = computed(() => {
    if (!model().isGit) return false;
    if (props.showBranch && workspace()?.branch) return true;
    if (props.showSync && (ahead() > 0 || behind() > 0)) return true;
    if (props.showDiff && hasDiff()) return true;
    if (props.showPr && workspace()?.pr != null) return true;
    return false;
  });

  const triggerTooltip = computed(() => {
    const summary = model().summary;
    if (!summary) return "Git";
    const parts = [summary.branch, ...summary.facts];
    const primary = model().primary;
    if (primary?.kind === "action") parts.push(`Next: ${primary.label}`);
    else if (primary?.kind === "state") parts.push(primary.label);
    return parts.join(" · ");
  });

  const triggerA11y = computed(() => {
    const branch = workspace()?.branch;
    return branch ? `Git status: ${branch}` : "Git status";
  });

  // Only what the branch calls for now; everything else waits under "More".
  const isDue = (action: GitActionKind) =>
    (action === "push" && ahead() > 0) || (action === "pull" && behind() > 0);
  const dueActions = computed(() => model().secondary.filter(isDue));
  const otherActions = computed(() => model().secondary.filter((action) => !isDue(action)));
  const hasMore = computed(() => ctrl.git != null && model().hostOnline && !model().readOnly);

  const currentMergeMethod = () => selectedMergeMethod(props.workspaceId);

  return (
    <If when={hasVisibleTriggerPart()}>
      <View class="min-w-0 shrink flex-row items-center">
        <Popover
          open={open()}
          onOpenChange={(next) => {
            if (next) more.set(false);
            open.set(next);
          }}
        >
          <PopoverTrigger>
            <View
              role="button"
              accessibilityLabel={triggerA11y()}
              tooltip={tooltipBubble(triggerTooltip())}
              class="min-h-[26px] min-w-0 shrink flex-row items-center gap-2 rounded-md px-1.5 hover:bg-foreground/6"
            >
              <If when={props.showBranch && workspace()?.branch}>
                <View class="min-w-0 shrink flex-row items-center gap-1">
                  <Icon icon={GitBranchIcon} size={12} tint={token("muted-foreground")} />
                  <Text
                    class="min-w-0 shrink line-clamp-1 text-xs text-muted-foreground"
                    style={{
                      maxWidth: props.branchMaxWidth,
                      numberOfLines: 1,
                      textOverflow: "ellipsis-middle",
                    }}
                  >
                    {workspace()?.branch ?? ""}
                  </Text>
                </View>
              </If>

              <If when={props.showSync && (ahead() > 0 || behind() > 0)}>
                <View
                  accessible
                  accessibilityLabel={`${ahead()} ahead of remote, ${behind()} behind`}
                  class="shrink-0 flex-row items-center gap-1"
                >
                  <If when={ahead() > 0}>
                    <Icon icon={ArrowUpIcon} size={11} tint={token("muted-foreground")} />
                    <Text class="text-xs text-muted-foreground">{ahead()}</Text>
                  </If>
                  <If when={behind() > 0}>
                    <Icon icon={ArrowDownIcon} size={11} tint={token("muted-foreground")} />
                    <Text class="text-xs text-muted-foreground">{behind()}</Text>
                  </If>
                </View>
              </If>

              <If when={props.showDiff && hasDiff()}>
                <View class="shrink-0 flex-row items-center gap-1">
                  <Text class="text-xs text-success">
                    +{workspace()?.diffStats?.additions ?? 0}
                  </Text>
                  <Text class="text-xs text-destructive">
                    −{workspace()?.diffStats?.deletions ?? 0}
                  </Text>
                </View>
              </If>

              <If when={props.showPr ? workspace()?.pr : undefined}>
                {(pr) => (
                  <View class="shrink-0 flex-row items-center gap-1">
                    <Icon icon={GitPullRequestIcon} size={12} tint={token("muted-foreground")} />
                    <Text class="text-xs text-muted-foreground">#{pr().number}</Text>
                    <If when={pr().checksStatus === "passing"}>
                      <Icon icon={CheckIcon} size={11} tint={token("success")} />
                    </If>
                    <If when={pr().checksStatus === "failing"}>
                      <Icon icon={CloseIcon} size={11} tint={token("destructive")} />
                    </If>
                    <If when={pr().checksStatus === "pending"}>
                      <View class="size-1.5 rounded-full bg-warning" />
                    </If>
                  </View>
                )}
              </If>
            </View>
          </PopoverTrigger>

          <PopoverContent side="top" align="start" width={316}>
            <View class="gap-3">
              {/* Branch and change summary */}
              <If when={model().summary}>
                {(summary) => (
                  <View class="gap-0.5 px-1">
                    <View class="flex-row items-center gap-1.5">
                      <Icon icon={GitBranchIcon} size={13} tint={token("muted-foreground")} />
                      <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {summary().baseBranch
                          ? `${summary().branch} → ${summary().baseBranch}`
                          : summary().branch}
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center gap-2 pl-5">
                      <If
                        when={summary().isDirty}
                        else={<Text class="text-xs text-muted-foreground">Clean</Text>}
                      >
                        <View class="flex-row items-center gap-1">
                          <Text class="text-xs text-success">+{summary().additions}</Text>
                          <Text class="text-xs text-destructive">−{summary().deletions}</Text>
                        </View>
                      </If>
                      <If when={summary().ahead > 0}>
                        <Text class="text-xs text-muted-foreground">
                          {`↑${summary().ahead} ahead`}
                        </Text>
                      </If>
                      <If when={summary().behind > 0}>
                        <Text class="text-xs text-muted-foreground">
                          {`↓${summary().behind} behind`}
                        </Text>
                      </If>
                    </View>
                  </View>
                )}
              </If>

              {/* Pull request status and open link */}
              <If when={workspace()?.pr}>
                {(pr) => (
                  <View class="flex-row items-center gap-2 rounded-md bg-foreground/5 px-2 py-1.5">
                    <Icon
                      icon={GitPullRequestIcon}
                      size={14}
                      tint={
                        pr().checksStatus === "failing"
                          ? token("destructive")
                          : pr().checksStatus === "passing"
                            ? token("success")
                            : token("muted-foreground")
                      }
                    />
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text class="truncate text-xs font-medium text-foreground">
                        {`#${pr().number} ${pr().title}`}
                      </Text>
                      <Text
                        class={`text-xs ${
                          pr().checksStatus === "failing"
                            ? "text-destructive"
                            : pr().checksStatus === "passing"
                              ? "text-success"
                              : "text-muted-foreground"
                        }`}
                      >
                        {prStateLabel(pr())}
                      </Text>
                    </View>
                    <IconButton
                      size="sm"
                      icon={ExternalLinkIcon}
                      accessibilityLabel={`Open pull request #${pr().number}`}
                      tooltip={tooltipBubble("Open PR in browser")}
                      onPress={() => {
                        open.set(false);
                        void openUrl(pr().url);
                      }}
                    />
                  </View>
                )}
              </If>

              {/* Unknown outcome lock: never auto-retries; only offers Check status */}
              <If when={ctrl.unknownOutcome()}>
                {(unknown) => (
                  <View class="items-start gap-2 rounded-md bg-foreground/5 p-2">
                    <Text class="text-xs text-warning">{unknown().message}</Text>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ctrl.busy()}
                      onPress={() => void ctrl.checkStatus()}
                    >
                      Check status
                    </Button>
                  </View>
                )}
              </If>

              {/* Single primary next step */}
              <If when={model().primary}>
                {(primary) => {
                  const isWarningState = () => {
                    const p = primary();
                    return p.kind === "state" && p.tone === "warning";
                  };
                  const isDestructiveAction = () => {
                    const p = primary();
                    return p.kind === "action" && p.destructive === true;
                  };
                  const isActionDisabled = () => {
                    const p = primary();
                    return p.kind === "action" && p.action !== "open_pr" && ctrl.locked();
                  };
                  return (
                    <View class="gap-1.5">
                      <If
                        when={primary().kind === "action"}
                        else={
                          <Text
                            class={`px-1 text-xs ${
                              isWarningState()
                                ? "font-medium text-warning"
                                : "text-muted-foreground"
                            }`}
                          >
                            {primary().label}
                          </Text>
                        }
                      >
                        <Button
                          size="sm"
                          class="w-full"
                          variant={isDestructiveAction() ? "destructive" : "default"}
                          disabled={isActionDisabled()}
                          onPress={() => {
                            const decision = primary();
                            open.set(false);
                            ctrl.runPrimary(decision);
                          }}
                        >
                          {primary().label}
                        </Button>
                      </If>

                      <If when={model().canMergePr && model().prMergeReady}>
                        <View class="flex-row items-center gap-1 px-0.5">
                          <Each of={MERGE_METHODS} key={(m) => m}>
                            {(m) => (
                              <View
                                role="button"
                                accessibilityLabel={`Merge method: ${m()}`}
                                onPress={() => setSelectedMergeMethod(props.workspaceId, m())}
                                class={`flex-1 items-center rounded px-1.5 py-0.5 ${
                                  currentMergeMethod() === m()
                                    ? "bg-foreground/12"
                                    : "hover:bg-foreground/6"
                                }`}
                              >
                                <Text
                                  class={`text-xs ${
                                    currentMergeMethod() === m()
                                      ? "font-medium text-foreground"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {m()}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </If>

              {/* Secondary actions list */}
              <View class="gap-0.5">
                <CardActionRow
                  label="View changes"
                  onPress={() => {
                    open.set(false);
                    props.onOpenChanges();
                  }}
                />

                <Each of={dueActions()} key={(action) => action}>
                  {(action) => (
                    <CardActionRow
                      label={GIT_ACTION_LABELS[action()]}
                      disabled={ctrl.locked()}
                      onPress={() => {
                        open.set(false);
                        ctrl.start(action());
                      }}
                    />
                  )}
                </Each>

                <If when={hasMore()}>
                  <View
                    role="button"
                    accessibilityLabel="More Git actions"
                    onPress={() => more.update((shown) => !shown)}
                    class="min-h-[28px] flex-row items-center gap-2 rounded-md px-2 py-1 hover:bg-foreground/6 active:bg-foreground/12"
                  >
                    <Text class="min-w-0 flex-1 text-xs text-muted-foreground">More</Text>
                    <Icon
                      icon={more() ? ChevronUpIcon : ChevronDownIcon}
                      size={12}
                      tint={token("muted-foreground")}
                    />
                  </View>
                </If>

                <If when={more()}>
                  <>
                    <If when={otherActions().length > 0 || model().canAutoMerge}>
                      <View class="mt-1 gap-0.5">
                        <Each of={otherActions()} key={(action) => action}>
                          {(action) => (
                            <CardActionRow
                              label={GIT_ACTION_LABELS[action()]}
                              disabled={ctrl.locked()}
                              onPress={() => {
                                open.set(false);
                                ctrl.start(action());
                              }}
                            />
                          )}
                        </Each>

                        <If when={model().canAutoMerge}>
                          <CardActionRow
                            label={autoMergeLabel(currentMergeMethod())}
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.runAutoMerge(true, currentMergeMethod());
                            }}
                          />
                        </If>
                      </View>
                    </If>

                    <If when={ctrl.git && model().hostOnline}>
                      <View class="mt-1 gap-0.5">
                        <If when={ctrl.may("checkout.branch.switch.request")}>
                          <CardActionRow
                            label="Switch branch…"
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.openSwitchBranch();
                            }}
                          />
                        </If>
                        <If when={ctrl.may("checkout.set_base.request")}>
                          <CardActionRow
                            label="Base branch…"
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.openBaseBranch();
                            }}
                          />
                        </If>
                        <If when={ctrl.may("checkout.rename_branch.request")}>
                          <CardActionRow
                            label="Rename branch…"
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.openRenameBranch();
                            }}
                          />
                        </If>
                        <If when={ctrl.may("checkout.stash.save.request")}>
                          <CardActionRow
                            label="Stashes…"
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.openStash();
                            }}
                          />
                        </If>
                        <If when={ctrl.may("checkout.merge_from_base.request")}>
                          <CardActionRow
                            label="Merge from base"
                            disabled={ctrl.locked()}
                            onPress={() => {
                              open.set(false);
                              ctrl.runMergeFromBase();
                            }}
                          />
                        </If>
                        <CardActionRow
                          label="Refresh status"
                          disabled={ctrl.busy()}
                          onPress={() => void ctrl.checkStatus()}
                        />
                      </View>
                    </If>

                    <If when={model().canReset}>
                      <View class="mt-1">
                        <CardActionRow
                          label={GIT_ACTION_LABELS.reset_workspace}
                          destructive
                          disabled={ctrl.locked()}
                          onPress={() => {
                            open.set(false);
                            ctrl.start("reset_workspace");
                          }}
                        />
                      </View>
                    </If>
                  </>
                </If>
              </View>
            </View>
          </PopoverContent>
        </Popover>
        {ctrl.renderDialogs()}
      </View>
    </If>
  );
}

function CardActionRow(props: {
  readonly label: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View
      role="button"
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      class={`min-h-[28px] flex-row items-center gap-2 rounded-md px-2 py-1 ${
        props.disabled ? "opacity-45" : "hover:bg-foreground/6 active:bg-foreground/12"
      }`}
    >
      <Text
        class={`min-w-0 flex-1 truncate text-xs ${
          props.destructive ? "text-destructive" : "text-foreground"
        }`}
      >
        {props.label}
      </Text>
    </View>
  );
}

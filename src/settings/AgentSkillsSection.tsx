// Host orchestration skills settings (original `agent-skills/index.tsx` + `selection-sheet.tsx`).
// Every action writes once; failures show an unknown outcome and offer `Check status` without
// automatically re-sending the request.

import { computed, horizontalSizeClass, Loading, platform, resource, signal, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  MoreIcon,
  PencilIcon,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Spinner,
  Switch,
  Trash2Icon,
} from "@/ui";

import {
  type AgentSkillOperation,
  type AgentSkillSelection,
  type AgentSkillsStatus,
  useAgentSkillsPort,
} from "./agent-skills-port";
import { SettingsEmpty, SettingsGroup, SettingsRow } from "./settings-ui";

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Check status to see what it holds.";

const OP_KIND_ORDER: Record<AgentSkillOperation["kind"], number> = {
  add: 0,
  update: 1,
  delete: 2,
};

const OP_LABEL: Record<AgentSkillOperation["kind"], string> = {
  add: "Add skill",
  update: "Update skill",
  delete: "Delete skill",
};

function formatUpdateMessage(ops: readonly AgentSkillOperation[]): string {
  if (ops.length === 0) return "Sync bundled skills to this host.";
  return [...ops]
    .sort((a, b) => OP_KIND_ORDER[a.kind] - OP_KIND_ORDER[b.kind] || a.name.localeCompare(b.name))
    .map((op) => `${OP_LABEL[op.kind]} ${op.name}`)
    .join("\n");
}

function isSkillSelected(draft: AgentSkillSelection, name: string): boolean {
  return draft.mode === "all" || draft.skills.includes(name);
}

export interface AgentSkillsSectionProps {
  readonly serverId: string;
}

export function AgentSkillsSection(props: AgentSkillsSectionProps) {
  const store = AitStoreContext();
  const port = useAgentSkillsPort();
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  const online = computed(
    () => props.serverId.length > 0 && store.hostSnapshot(props.serverId)?.status === "online",
  );
  const supported = computed(
    () => Boolean(port && props.serverId && port.supports(props.serverId, "skillManagement")),
  );

  const statusOverride = signal<AgentSkillsStatus | null>(null);
  const statusQuery = resource(
    () => (port && online() && supported() ? props.serverId : null),
    async (serverId): Promise<AgentSkillsStatus> => {
      statusOverride.set(null);
      return port!.getStatus(serverId);
    },
  );
  const status = computed(() => statusOverride() ?? statusQuery() ?? null);

  const working = signal(false);
  const failure = signal<string | null>(null);
  const confirmUpdateServer = signal<string | null>(null);
  const confirmUninstallServer = signal<string | null>(null);
  const choosingServer = signal<string | null>(null);

  const maintenanceOps = computed(
    () => status()?.ops.filter((op) => op.kind !== "delete") ?? [],
  );
  const displayState = computed(() => {
    const s = status();
    if (!s) return null;
    if (s.state === "drift" && maintenanceOps().length === 0) return "up-to-date";
    return s.state;
  });
  const hasSelected = computed(() => {
    const s = status();
    if (!s) return false;
    if (s.selection.mode === "all") return s.available.length > 0;
    return s.selection.skills.some((name) => s.available.includes(name));
  });

  const canInstall = () => hasSelected() && displayState() === "not-installed";
  const canUpdate = () => hasSelected() && displayState() === "drift";
  const canUninstall = () =>
    hasSelected() && (displayState() === "up-to-date" || displayState() === "drift");
  const chooseIsPrimary = () => !canInstall() && !canUpdate();
  const hasMenuItems = () => !chooseIsPrimary() || canUninstall();

  const rowDescription = () => {
    const installed = status()?.installed ?? [];
    if (installed.length > 0) return installed.join(", ");
    return "Teach your agents to orchestrate through the CLI.";
  };

  const checkStatus = () => {
    failure.set(null);
    statusOverride.set(null);
    statusQuery.refetch();
  };

  const runAction = async (work: () => Promise<AgentSkillsStatus>, prefix: string) => {
    if (!port || working()) return;
    working.set(true);
    failure.set(null);
    try {
      const next = await work();
      statusOverride.set(next);
    } catch {
      failure.set(`${prefix} ${UNKNOWN_OUTCOME}`);
    } finally {
      working.set(false);
    }
  };

  return (
    <If when={port}>
      <SettingsGroup
        title="Orchestration skills"
        bare={!online() || !supported() || (Boolean(statusQuery.error()) && !status())}
      >
        <If
          when={online() && supported()}
          else={
            <SettingsEmpty
              message={
                online()
                  ? "Update this host to manage orchestration skills"
                  : "Connect to this host to manage orchestration skills"
              }
            />
          }
        >
          <Loading fallback={<View class="py-3"><Spinner tint={token("muted-foreground")} /></View>}>
            <If
              when={statusQuery.error() && !status()}
              else={
                <View>
                  <SettingsRow
                    title="CLI skills"
                    badge={
                      <>
                        <If when={displayState() === "up-to-date"}>
                          <Badge size="sm">Installed</Badge>
                        </If>
                        <If when={displayState() === "drift"}>
                          <Badge size="sm">Update available</Badge>
                        </If>
                      </>
                    }
                    description={rowDescription()}
                    trailing={
                      <View class="flex-row items-center gap-1.5">
                        <If when={canInstall()}>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={working()}
                            onPress={() => {
                              const serverId = props.serverId;
                              void runAction(
                                () => port!.reconcile(serverId),
                                "Unable to update orchestration skills.",
                              );
                            }}
                          >
                            {working() ? "Installing…" : "Install"}
                          </Button>
                        </If>
                        <If when={canUpdate()}>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={working()}
                            onPress={() => confirmUpdateServer.set(props.serverId)}
                          >
                            {working() ? "Working…" : "Update"}
                          </Button>
                        </If>
                        <If when={chooseIsPrimary()}>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={status() === null || working()}
                            accessibilityLabel="Choose skills"
                            onPress={() => choosingServer.set(props.serverId)}
                          >
                            Choose skills
                          </Button>
                        </If>
                        <If when={hasMenuItems()}>
                          <Menu>
                            <MenuTrigger
                              size="sm"
                              variant="ghost"
                              icon={MoreIcon}
                              disabled={status() === null || working()}
                              accessibilityLabel="Orchestration skills actions"
                            />
                            <MenuContent align="end">
                              <If when={!chooseIsPrimary()}>
                                <MenuItem
                                  icon={PencilIcon}
                                  accessibilityLabel="Choose skills"
                                  onSelect={() => choosingServer.set(props.serverId)}
                                >
                                  Choose skills
                                </MenuItem>
                              </If>
                              <If when={canUninstall()}>
                                <MenuItem
                                  destructive
                                  icon={Trash2Icon}
                                  accessibilityLabel="Uninstall"
                                  onSelect={() => confirmUninstallServer.set(props.serverId)}
                                >
                                  Uninstall
                                </MenuItem>
                              </If>
                            </MenuContent>
                          </Menu>
                        </If>
                      </View>
                    }
                  />

                  <If when={failure()}>
                    {(text) => (
                      <View class="mb-2 flex-row flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-3.5 py-2">
                        <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
                        <Button size="sm" variant="outline" onPress={checkStatus}>
                          Check status
                        </Button>
                      </View>
                    )}
                  </If>
                </View>
              }
            >
              <SettingsEmpty
                message="Unable to check orchestration skills status."
                action={
                  <Button size="sm" variant="outline" onPress={checkStatus}>
                    Retry
                  </Button>
                }
              />
            </If>
          </Loading>

          <AlertDialog
            open={confirmUpdateServer() !== null}
            onOpenChange={(open) => {
              if (!open) confirmUpdateServer.set(null);
            }}
            onAction={(id) => {
              const target = confirmUpdateServer();
              confirmUpdateServer.set(null);
              if (id === "update-skills" && target) {
                void runAction(
                  () => port!.reconcile(target),
                  "Unable to update orchestration skills.",
                );
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Update Ait skills?</AlertDialogTitle>
                <AlertDialogDescription>
                  {formatUpdateMessage(maintenanceOps())}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction id="update-skills">Update</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <AlertDialog
            open={confirmUninstallServer() !== null}
            onOpenChange={(open) => {
              if (!open) confirmUninstallServer.set(null);
            }}
            onAction={(id) => {
              const target = confirmUninstallServer();
              confirmUninstallServer.set(null);
              if (id === "uninstall-skills" && target) {
                void runAction(
                  () => port!.uninstall(target),
                  "Unable to uninstall orchestration skills.",
                );
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Uninstall Ait skills?</AlertDialogTitle>
                <AlertDialogDescription>
                  Removes all Ait orchestration skills from ~/.agents, ~/.claude, ~/.codex on this host.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction id="uninstall-skills" role="destructive">
                  Uninstall
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <If when={status()}>
            {(current) => (
              <SkillSelectionModal
                open={choosingServer() !== null}
                isCompact={isCompact()}
                serverId={choosingServer() ?? props.serverId}
                available={current().available}
                selection={current().selection}
                onSaved={(next) => statusOverride.set(next)}
                onCheckStatus={checkStatus}
                onClose={() => choosingServer.set(null)}
              />
            )}
          </If>
        </If>
      </SettingsGroup>
    </If>
  );
}

function SkillSelectionModal(props: {
  readonly open: boolean;
  readonly isCompact: boolean;
  readonly serverId: string;
  readonly available: readonly string[];
  readonly selection: AgentSkillSelection;
  readonly onSaved: (next: AgentSkillsStatus) => void;
  readonly onCheckStatus: () => void;
  readonly onClose: () => void;
}) {
  const port = useAgentSkillsPort();
  const draft = signal<AgentSkillSelection>(props.selection);
  const saving = signal(false);
  const saveError = signal<string | null>(null);
  const pendingRemovals = signal<readonly string[] | null>(null);

  const allSkills = () => draft().mode === "all";

  const toggleAll = (nextAll: boolean) => {
    draft.set(nextAll ? { mode: "all" } : { mode: "custom", skills: [...props.available] });
  };

  const toggleSkill = (name: string) => {
    const current = draft();
    if (current.mode === "all") return;
    const skills = current.skills.includes(name)
      ? current.skills.filter((one) => one !== name)
      : [...current.skills, name].sort();
    draft.set({ mode: "custom", skills });
  };

  const submit = async (confirmedRemovals?: readonly string[]) => {
    if (!port || saving()) return;
    saving.set(true);
    saveError.set(null);
    try {
      const result = await port.saveSelection(props.serverId, draft(), confirmedRemovals);
      if (result.confirmationRequired && result.confirmationRequired.removals.length > 0) {
        if (confirmedRemovals) {
          saveError.set("Could not save your skill selection.");
          return;
        }
        pendingRemovals.set(result.confirmationRequired.removals);
        return;
      }
      props.onSaved(result);
      props.onClose();
    } catch {
      saveError.set(`Could not save your skill selection. ${UNKNOWN_OUTCOME}`);
    } finally {
      saving.set(false);
    }
  };

  const body = () => (
    <View class="gap-4">
      <View class="flex-row items-center justify-between gap-3 rounded-xl bg-muted px-3.5 py-2.5">
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-sm font-medium text-foreground">All skills</Text>
          <Text class="text-xs text-muted-foreground">
            Keep every bundled skill installed, including ones added later.
          </Text>
        </View>
        <Switch
          checked={allSkills()}
          disabled={saving()}
          accessibilityLabel="All skills"
          onCheckedChange={toggleAll}
        />
      </View>

      <View class="gap-2">
        <Text class="text-xs font-medium text-muted-foreground">Bundled skills</Text>
        <If
          when={props.available.length > 0}
          else={<Text class="text-xs text-muted-foreground">This host bundles no skills.</Text>}
        >
          <View class="gap-1.5">
            <Each of={props.available} key={(name) => name}>
              {(name) => (
                <Checkbox
                  checked={isSkillSelected(draft(), name())}
                  disabled={allSkills() || saving()}
                  onCheckedChange={() => toggleSkill(name())}
                >
                  {name()}
                </Checkbox>
              )}
            </Each>
          </View>
        </If>
      </View>

      <If when={saveError()}>
        {(text) => (
          <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-3.5 py-2">
            <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
            <Button
              size="sm"
              variant="outline"
              onPress={() => {
                saveError.set(null);
                props.onCheckStatus();
              }}
            >
              Check status
            </Button>
          </View>
        )}
      </If>
    </View>
  );

  const actions = () => (
    <View class="flex-row justify-end gap-2">
      <Button size="sm" variant="outline" disabled={saving()} onPress={props.onClose}>
        Cancel
      </Button>
      <Button size="sm" disabled={saving()} onPress={() => void submit()}>
        {saving() ? "Saving…" : "Save"}
      </Button>
    </View>
  );

  return (
    <View>
      <If
        when={props.isCompact}
        else={
          <Dialog
            open={props.open}
            onOpenChange={(open) => {
              if (!open && !saving()) props.onClose();
            }}
          >
            <DialogContent width={460}>
              <DialogHeader>
                <DialogTitle>Choose skills</DialogTitle>
                <DialogDescription>Select which bundled skills stay installed on this host.</DialogDescription>
              </DialogHeader>
              {body()}
              <DialogFooter>{actions()}</DialogFooter>
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet
          open={props.open}
          onOpenChange={(open) => {
            if (!open && !saving()) props.onClose();
          }}
        >
          <SheetContent side="bottom" detents={["large"]}>
            <SheetHeader>
              <SheetTitle>Choose skills</SheetTitle>
              <SheetDescription>Select which bundled skills stay installed on this host.</SheetDescription>
            </SheetHeader>
            <View class="px-4 py-2">{body()}</View>
            <SheetFooter>{actions()}</SheetFooter>
          </SheetContent>
        </Sheet>
      </If>

      <AlertDialog
        open={pendingRemovals() !== null}
        onOpenChange={(open) => {
          if (!open) pendingRemovals.set(null);
        }}
        onAction={(id) => {
          const removals = pendingRemovals();
          pendingRemovals.set(null);
          if (id === "remove-skills" && removals) {
            void submit(removals);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove deselected skills?</AlertDialogTitle>
            <AlertDialogDescription>
              {`${(pendingRemovals() ?? []).join(", ")} will be deleted from ~/.agents, ~/.claude, and ~/.codex on this host. Anything you added inside those skill folders is deleted too.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="remove-skills" role="destructive">
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}

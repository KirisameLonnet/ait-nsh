// How much disk each Workspace's folder uses, measured when the user asks
// (`workspace.storage.scan` / `get`), with archiving for one or several, and the Host's shared
// storage with compaction and a health check. As the original app's workspace storage page.

import { cleanup, computed, effect, signal, Text, View } from "nsh";

import type { CompactOutcome, DoctorOutcome, WorkspaceStorage } from "@/contracts/host-settings";
import { ArchiveIcon, Button, Checkbox, IconButton, Progress, tooltipBubble } from "@/ui";

import { ConfirmDialog, LoadError, WriteProblem } from "./common";
import { createHostData, createWriter, useHostSettingsPort } from "./state";
import {
  archiveEffect,
  archiveOrder,
  buildRows,
  bulkQuestion,
  bytes,
  freesLabel,
  measuredTotal,
  rowQuestion,
  type StorageRow,
  strands,
  summarizePools,
  timeAgo,
  unlisted,
} from "./storage-model";
import {
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
  settingsCardPadX,
} from "../settings-ui";

/** While the Host measures, its progress is read this often. */
const SCAN_POLL_MS = 1_000;

const GET = "workspace.storage.get.request";

const CALCULATE_TIP =
  "Calculating reads every workspace folder and can take a few minutes when there are many large ones.";

const SHARED_POOL_TIP =
  "Archiving one workspace does not immediately free its full size in deduplicated storage. Run compaction to reclaim space.";

function compactText(outcomes: readonly CompactOutcome[]): string {
  const total = (pick: (one: CompactOutcome) => number) =>
    outcomes.reduce((all, one) => all + pick(one), 0);
  const freed = total((one) => one.freedBytes);
  const busy = total((one) => one.busyWorkspaces);
  const span = `${bytes(total((one) => one.physicalBytesBefore))} → ${bytes(total((one) => one.physicalBytesAfter))}`;
  if (busy > 0 && freed === 0) {
    return `Skipped ${busy} busy workspace(s); close active sessions or terminals and try again.`;
  }
  if (busy > 0) return `Freed ${bytes(freed)} (${span}), skipped ${busy} busy workspace(s).`;
  if (freed === 0) {
    return `Compaction complete: storage is already compact (${bytes(total((one) => one.physicalBytesAfter))}).`;
  }
  return `Compaction complete: freed ${bytes(freed)} (${span}).`;
}

function doctorText(outcomes: readonly DoctorOutcome[]): string {
  const failed = outcomes.filter((one) => !one.ok);
  if (failed.length === 0) return "Health check passed.";
  const details = failed
    .map((one) => one.message)
    .filter(Boolean)
    .join("; ");
  return details
    ? `Health check found issues: ${details}`
    : "Health check found issues. See the host's log for details.";
}

interface Question {
  readonly serverId: string;
  readonly title: string;
  readonly message: string;
  readonly targets: readonly StorageRow[];
  readonly bulk: boolean;
}

export function HostStorageSettingsPage(props: { readonly serverId: string }) {
  const port = useHostSettingsPort();
  const host = () => port.host(props.serverId);
  // Computed, so that a change elsewhere in the host list neither reads nor restarts the poll.
  const supported = computed(
    () => host().online && host().wholeHost && port.supports(props.serverId, GET),
  );
  const maintenance = () =>
    host().wholeHost &&
    port.supports(props.serverId, "workspace.storage.compact.request") &&
    port.supports(props.serverId, "workspace.storage.doctor.request");

  const data = createHostData<WorkspaceStorage>(supported, () => port.storage(props.serverId));
  const scanner = createWriter();
  const compactor = createWriter();
  const checker = createWriter();
  const archiver = createWriter();
  const compacted = signal<string | null>(null);
  const checked = signal<{ readonly text: string; readonly failed: boolean } | null>(null);

  effect(() => {
    if (!supported() || data.value()?.state !== "scanning" || data.loading()) return;
    const timer = setTimeout(() => void data.reload(), SCAN_POLL_MS);
    cleanup(() => clearTimeout(timer));
  });

  const workspaces = computed(() => port.workspaces(props.serverId));
  const entries = () => data.value()?.entries ?? [];
  const rows = computed(() => buildRows(entries(), workspaces()));
  const others = computed(() => unlisted(entries(), workspaces()));
  const pools = computed(() => summarizePools(data.value()?.sharedPools ?? [], rows()));
  const totalBytes = computed(() => {
    const total = measuredTotal(rows()).bytes;
    if (total > 0) return total;
    return rows().reduce((max, row) => Math.max(max, row.bytes ?? 0), 0);
  });
  const picked = signal<ReadonlySet<string>>(new Set<string>());
  const selected = computed(
    () =>
      new Set(
        rows()
          .filter((row) => picked().has(row.workspace.id))
          .map((row) => row.workspace.id),
      ),
  );
  const effectOfSelection = computed(() => archiveEffect(rows(), selected(), others()));
  const question = signal<Question | null>(null);
  const progress = signal<{ done: number; total: number } | null>(null);
  const refusal = signal<string | null>(null);

  const scanning = () => scanner.busy() || data.value()?.state === "scanning";
  const scanned = () => data.value() !== undefined && data.value()!.state !== "idle";
  const busy = () => archiver.busy();
  // Sizes arriving from a scan reorder the list, so a selection waits for it.
  const selectable = () => !busy() && !scanning();

  const toggle = (id: string) =>
    picked.update((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const allSelected = () => rows().length > 0 && selected().size === rows().length;

  const scan = () =>
    void scanner.run("Could not calculate", async () =>
      data.set(await port.scanStorage(props.serverId)),
    );
  const compact = () =>
    void compactor.run("Could not compact", async () => {
      compacted.set(null);
      const result = await port.compactStorage(props.serverId);
      compacted.set(compactText(result.outcomes));
      const current = data.value();
      if (current && result.sharedPools) data.set({ ...current, sharedPools: result.sharedPools });
    });
  const doctor = () =>
    void checker.run("Could not check", async () => {
      checked.set(null);
      const { outcomes } = await port.doctorStorage(props.serverId);
      checked.set({
        text: doctorText(outcomes),
        failed: outcomes.some((one) => !one.ok),
      });
    });

  /** One at a time, once: a lost answer stops the run, and what is left is not sent. */
  const archive = async (serverId: string, targets: readonly StorageRow[], bulk: boolean) => {
    refusal.set(null);
    const failed: StorageRow[] = [];
    await archiver.run("Could not archive", async () => {
      progress.set({ done: 0, total: targets.length });
      for (const [index, row] of archiveOrder(targets).entries()) {
        // One that could not be archived still sits in this one's directory.
        if (failed.some((left) => strands(row, left))) {
          failed.push(row);
        } else {
          try {
            await port.archiveWorkspace(serverId, row.workspace.id);
          } catch (error) {
            const code = (error as { code?: unknown }).code;
            if (code === "core_connection_lost" || code === "core_timeout") throw error;
            failed.push(row);
            if (!bulk) throw error;
          }
        }
        progress.set({ done: index + 1, total: targets.length });
      }
    });
    progress.set(null);
    if (!bulk) return;
    picked.set(new Set(failed.map((row) => row.workspace.id)));
    if (failed.length > 0) {
      refusal.set(`Could not archive: ${failed.map((row) => row.workspace.name).join(", ")}`);
    }
  };

  const askRow = (row: StorageRow) =>
    question.set({
      serverId: props.serverId,
      title: `Archive ${row.workspace.name}?`,
      message: rowQuestion(row, archiveEffect(rows(), new Set([row.workspace.id]), others())),
      targets: [row],
      bulk: false,
    });
  const askSelected = () => {
    const targets = rows().filter((row) => selected().has(row.workspace.id));
    if (targets.length === 0) return;
    question.set({
      serverId: props.serverId,
      title: "Archive the selected workspaces?",
      message: bulkQuestion(targets.length, effectOfSelection()),
      targets,
      bulk: true,
    });
  };

  const unavailableText = () => {
    if (!host().online) return "Connect to this host to see workspace storage";
    if (!host().wholeHost) {
      return "Workspace storage is shown only to people who have access to the whole host.";
    }
    return "Update this host to see workspace storage.";
  };

  const overviewTitle = () => {
    if (!scanned()) return "Disk usage";
    const storage = data.value()!;
    if (storage.state === "scanning") {
      return `Measuring… ${rows().filter((row) => row.status !== "pending").length} of ${rows().length}`;
    }
    const total = measuredTotal(rows());
    return total.exact ? `${bytes(total.bytes)} in total` : `More than ${bytes(total.bytes)} in total`;
  };

  const overviewDescription = () => {
    if (!scanned()) {
      return data.loading()
        ? "Reading the last calculation…"
        : "Nothing has been measured yet. Calculate disk usage across workspace folders.";
    }
    const storage = data.value()!;
    const parts: string[] = [];
    if (storage.completedAt) {
      parts.push(`Calculated ${timeAgo(new Date(storage.completedAt), new Date())}`);
    } else if (storage.state === "complete") {
      parts.push(`${rows().length} ${rows().length === 1 ? "workspace" : "workspaces"} measured`);
    }
    if (storage.state === "complete" && others().length > 0) {
      parts.push(`${others().length} added since scan`);
    }
    return parts.length > 0
      ? parts.join(" · ")
      : "Disk space used by workspace folders on this host.";
  };

  const note = (row: StorageRow) => {
    if (row.status === "missing") return "Folder not found";
    if (row.status === "failed") return "Folder could not be read";
    if (row.reclaimPath === null) return "Archiving keeps these files on disk";
    return row.reclaimPath === row.path
      ? ""
      : `Shared folder ${row.reclaimPath} (deleted when last workspace is archived)`;
  };

  const sizeLabel = (row: StorageRow) => {
    if (row.bytes !== null) {
      return row.truncated ? `More than ${bytes(row.bytes)}` : bytes(row.bytes);
    }
    return row.status === "pending" ? "Measuring…" : "—";
  };

  const sharePercent = (row: StorageRow) => {
    const denom = totalBytes();
    if (row.bytes === null || denom <= 0) return 0;
    return Math.min(100, Math.max(2, Math.round((row.bytes / denom) * 100)));
  };

  return (
    <SettingsPageBody>
      <If
        when={supported()}
        else={
          <SettingsGroup title="Workspace storage" bare>
            <SettingsEmpty message={unavailableText()} />
          </SettingsGroup>
        }
      >
        <SettingsGroup title="Workspace storage">
          <SettingsRow
            title={overviewTitle()}
            description={overviewDescription()}
            tooltip={!scanned() ? CALCULATE_TIP : undefined}
            trailing={
              <Button size="sm" variant="outline" disabled={scanning() || busy()} onPress={scan}>
                {scanning() ? "Calculating…" : scanned() ? "Recalculate" : "Calculate"}
              </Button>
            }
          />
        </SettingsGroup>
      </If>

      <If when={data.error()}>
        {(message) => <LoadError message={message()} onRetry={() => void data.reload()} />}
      </If>
      <WriteProblem
        problem={
          scanner.problem() ?? compactor.problem() ?? checker.problem() ?? archiver.problem()
        }
        onReload={() => {
          for (const writer of [scanner, compactor, checker, archiver]) writer.clear();
          void data.reload();
        }}
      />
      <If when={refusal()}>
        {(text) => <Text class={`${settingsCardPadX()} text-sm text-destructive`}>{text()}</Text>}
      </If>

      <If when={supported() && scanned()}>
        <SettingsGroup
          title="Workspaces"
          bare={rows().length === 0}
          action={
            <If when={selected().size > 0}>
              <View class="flex-row items-center gap-2.5">
                <If when={!busy()}>
                  <Text class="text-xs text-muted-foreground">
                    {freesLabel(effectOfSelection())}
                  </Text>
                </If>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={!selectable()}
                  onPress={askSelected}
                >
                  {progress() && (progress()?.total ?? 0) > 1
                    ? `Archiving ${progress()?.done} of ${progress()?.total}…`
                    : `Archive selected (${selected().size})`}
                </Button>
              </View>
            </If>
          }
        >
          <If
            when={rows().length > 0}
            else={
              <SettingsEmpty
                message={
                  data.value()?.state === "scanning"
                    ? "Measuring workspaces…"
                    : "This host has no workspaces to measure."
                }
              />
            }
          >
            <If when={rows().length > 1}>
              <View class="min-h-[44px] flex-row items-center gap-3 py-2">
                <Checkbox
                  accessibilityLabel="Select all"
                  checked={allSelected()}
                  disabled={!selectable()}
                  onCheckedChange={() =>
                    picked.set(
                      allSelected()
                        ? new Set<string>()
                        : new Set(rows().map((row) => row.workspace.id)),
                    )
                  }
                />
                <Text class="text-xs text-muted-foreground">
                  {selected().size > 0 ? `${selected().size} selected` : "Select all"}
                </Text>
              </View>
            </If>
            <Each of={rows()} key={(row) => row.workspace.id}>
              {(row) => {
                const subline = () => note(row()) || row().path;
                return (
                  <View class="min-h-[52px] flex-row items-center gap-3 py-2.5">
                    <Checkbox
                      accessibilityLabel={`Select ${row().workspace.name}`}
                      checked={selected().has(row().workspace.id)}
                      disabled={!selectable()}
                      onCheckedChange={() => toggle(row().workspace.id)}
                    />
                    <View class="min-w-0 flex-1 gap-1.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {row().workspace.name}
                        </Text>
                        <Text class="shrink-0 text-xs font-medium text-foreground">
                          {sizeLabel(row())}
                        </Text>
                      </View>
                      <If when={row().bytes !== null && totalBytes() > 0}>
                        <Progress
                          value={sharePercent(row())}
                          trackClass="h-1 rounded-full bg-ait-selected"
                          indicatorClass="h-1 rounded-full bg-primary"
                        />
                      </If>
                      <Text class="line-clamp-1 text-xs text-muted-foreground">{subline()}</Text>
                    </View>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={ArchiveIcon}
                      accessibilityLabel={`Archive ${row().workspace.name}`}
                      tooltip={tooltipBubble("Archive")}
                      disabled={busy()}
                      onPress={() => askRow(row())}
                    />
                  </View>
                );
              }}
            </Each>
          </If>
        </SettingsGroup>

        <If when={pools()}>
          {(pool) => (
            <SettingsGroup
              title="Shared storage"
              description="Deduplicated storage shared across workspaces."
              tooltip={SHARED_POOL_TIP}
            >
              <SettingsRow
                title="Actual disk usage"
                description={`${pool().workspaces} ${pool().workspaces === 1 ? "workspace" : "workspaces"} · Logical ${bytes(pool().logical)}`}
                trailing={
                  <Text class="text-sm font-medium text-foreground">{bytes(pool().physical)}</Text>
                }
              />
              <SettingsRow
                title="Reclaimable space"
                description={
                  pool().saved > 0
                    ? `Saved ${bytes(pool().saved)}${pool().percent === null ? "" : ` (${pool().percent}%)`} via deduplication`
                    : "Deduplicated workspace pool"
                }
                trailing={
                  <Text class="text-sm font-medium text-foreground">
                    {bytes(pool().reclaimable)}
                  </Text>
                }
              />
              <If when={maintenance()}>
                <SettingsRow
                  title="Compact storage"
                  description={
                    compacted() ??
                    (pool().needsCompact
                      ? "Compaction is recommended to reclaim freed storage space."
                      : "Reclaim freed blocks from shared storage.")
                  }
                  wrapDescription
                  trailing={
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy() || scanning() || compactor.busy() || checker.busy()}
                      onPress={compact}
                    >
                      {compactor.busy() ? "Compacting…" : "Compact & reclaim space"}
                    </Button>
                  }
                />
                <SettingsRow
                  title="Storage health"
                  description={checked()?.text ?? "Verify deduplicated storage integrity."}
                  descriptionTone={checked()?.failed ? "destructive" : "muted"}
                  wrapDescription
                  trailing={
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy() || scanning() || compactor.busy() || checker.busy()}
                      onPress={doctor}
                    >
                      {checker.busy() ? "Checking…" : "Health check"}
                    </Button>
                  }
                />
              </If>
            </SettingsGroup>
          )}
        </If>
      </If>

      <ConfirmDialog
        open={question() !== null}
        title={question()?.title ?? ""}
        message={question()?.message ?? ""}
        confirm="Archive"
        onConfirm={() => {
          const asked = question();
          question.set(null);
          if (asked) void archive(asked.serverId, asked.targets, asked.bulk);
        }}
        onClose={() => question.set(null)}
      />
    </SettingsPageBody>
  );
}

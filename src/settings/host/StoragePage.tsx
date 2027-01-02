// How much disk each Workspace's folder uses, measured when the user asks
// (`workspace.storage.scan` / `get`), with archiving for one or several, and the Host's shared
// storage with compaction and a health check. As the original app's workspace storage page.

import { computed, cleanup, effect, signal, Text, View } from "nsh";

import type { CompactOutcome, DoctorOutcome, WorkspaceStorage } from "@/contracts/host-settings";
import { isMobileLayout } from "@/theme";
import { Button, Checkbox } from "@/ui";

import { ConfirmDialog, HostCard, HostSectionHeader, LoadError, Notice, WriteProblem } from "./common";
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

/** While the Host measures, its progress is read this often. */
const SCAN_POLL_MS = 1_000;

const GET = "workspace.storage.get.request";

function compactText(outcomes: readonly CompactOutcome[]): string {
  const total = (pick: (one: CompactOutcome) => number) => outcomes.reduce((all, one) => all + pick(one), 0);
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
  const details = failed.map((one) => one.message).filter(Boolean).join("; ");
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
  const supported = computed(() => host().online && host().wholeHost && port.supports(props.serverId, GET));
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
  const checked = signal<string | null>(null);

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
  const picked = signal<ReadonlySet<string>>(new Set<string>());
  const selected = computed(
    () => new Set(rows().filter((row) => picked().has(row.workspace.id)).map((row) => row.workspace.id)),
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
    void scanner.run("Could not calculate", async () => data.set(await port.scanStorage(props.serverId)));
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
      checked.set(doctorText((await port.doctorStorage(props.serverId)).outcomes));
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

  const notice = () => {
    if (!host().online) return "Connect to this host to see workspace storage";
    if (!host().wholeHost) return "Workspace storage is shown only to people who have access to the whole host.";
    if (!supported()) return "Update this host to see workspace storage.";
    if (scanned()) return null;
    if (data.loading()) return "Reading the last calculation…";
    return data.error()
      ? null
      : "Nothing has been measured yet. Calculating reads every workspace folder and can take a few minutes when there are many large ones.";
  };
  const summary = () => {
    const storage = data.value()!;
    if (storage.state === "scanning") {
      return `Measuring… ${rows().filter((row) => row.status !== "pending").length} of ${rows().length}`;
    }
    const total = measuredTotal(rows());
    const size = total.exact ? `${bytes(total.bytes)}` : `More than ${bytes(total.bytes)}`;
    return storage.completedAt
      ? `${size} in total · calculated ${timeAgo(new Date(storage.completedAt), new Date())}`
      : `${size} in total`;
  };
  const note = (row: StorageRow) => {
    if (row.status === "missing") return "Folder not found";
    if (row.status === "failed") return "Folder could not be read";
    if (row.reclaimPath === null) return "Archiving keeps these files on disk";
    return row.reclaimPath === row.path
      ? ""
      : `In ${row.reclaimPath}, which is deleted when the last workspace in it is archived`;
  };
  const size = (row: StorageRow) => {
    if (row.bytes !== null) return row.truncated ? `More than ${bytes(row.bytes)}` : bytes(row.bytes);
    return row.status === "pending" ? "Measuring…" : "—";
  };

  return (
    <View class="gap-7">
      <HostSectionHeader description="Disk space used by the folder of each workspace on this host." />
      <If when={supported()}>
        <View class="flex-row justify-end">
          <Button size="sm" variant="outline" disabled={scanning() || busy()} onPress={scan}>
            {scanning() ? "Calculating…" : scanned() ? "Recalculate" : "Calculate"}
          </Button>
        </View>
      </If>
      <If when={data.error()}>
        {(message) => <LoadError message={message()} onRetry={() => void data.reload()} />}
      </If>
      <WriteProblem
        problem={scanner.problem() ?? compactor.problem() ?? checker.problem() ?? archiver.problem()}
        onReload={() => {
          for (const writer of [scanner, compactor, checker, archiver]) writer.clear();
          void data.reload();
        }}
      />
      <If when={refusal()}>{(text) => <Text class="text-sm text-destructive">{text()}</Text>}</If>
      <If when={notice()}>{(text) => <Notice text={text()} />}</If>

      <If when={supported() && scanned()}>
        <If when={pools()}>
          {(pool) => (
            <HostCard class="gap-2 p-5">
              <Text class="text-sm font-semibold text-foreground">Shared workspace storage</Text>
              <Text class="text-xs text-muted-foreground">
                {pool().workspaces} {pool().workspaces === 1 ? "workspace" : "workspaces"} using deduplicated storage
              </Text>
              <Text class="text-xs text-muted-foreground">Logical total: {bytes(pool().logical)}</Text>
              <Text class="text-xs text-muted-foreground">Actual disk usage: {bytes(pool().physical)}</Text>
              <Text class="text-xs text-muted-foreground">
                Deduplication savings: {bytes(pool().saved)}
                {pool().percent === null ? "" : ` (${pool().percent}%)`}
              </Text>
              <Text class="text-xs text-muted-foreground">Reclaimable space: {bytes(pool().reclaimable)}</Text>
              <If when={pool().needsCompact}>
                <Text class="text-xs text-warning">Compaction is recommended to reclaim freed storage space.</Text>
              </If>
              <Text class="text-xs text-muted-foreground">
                Shares deduplicated storage — archiving one workspace does not immediately free its full size;
                compact above to reclaim space
              </Text>
              <If when={maintenance()}>
                <View class="flex-row flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy() || scanning() || compactor.busy() || checker.busy()}
                    onPress={compact}
                  >
                    {compactor.busy() ? "Compacting…" : "Compact & reclaim space"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy() || scanning() || compactor.busy() || checker.busy()}
                    onPress={doctor}
                  >
                    {checker.busy() ? "Checking…" : "Health check"}
                  </Button>
                </View>
              </If>
              <If when={compacted()}>{(text) => <Text class="text-xs text-foreground">{text()}</Text>}</If>
              <If when={checked()}>{(text) => <Text class="text-xs text-foreground">{text()}</Text>}</If>
            </HostCard>
          )}
        </If>

        <If when={rows().length > 0}>
          <Text class="text-sm font-medium text-foreground">{summary()}</Text>
        </If>
        <If when={data.value()?.state === "complete" && others().length > 0}>
          <Text class="text-xs text-muted-foreground">
            Workspaces added since this calculation: {others().length}. Recalculate to include them.
          </Text>
        </If>
        <If when={rows().length === 0}>
          <Notice text={data.value()?.state === "scanning" ? "Measuring…" : "This host has no workspaces to measure."} />
        </If>
        <If when={rows().length > 0}>
          <HostCard class="px-5 py-2">
            <View class="flex-row items-center justify-between gap-3 py-2">
              <Checkbox
                accessibilityLabel="Select all"
                checked={allSelected()}
                disabled={!selectable()}
                onCheckedChange={() =>
                  picked.set(allSelected() ? new Set<string>() : new Set(rows().map((row) => row.workspace.id)))
                }
              />
              <Text class="flex-1 text-xs text-muted-foreground">Select all</Text>
              <View class="flex-row items-center gap-3">
                <If when={selected().size > 0 && !busy()}>
                  <Text class="text-xs text-muted-foreground">{freesLabel(effectOfSelection())}</Text>
                </If>
                <Button size="sm" variant="destructive" disabled={selected().size === 0 || !selectable()} onPress={askSelected}>
                  {progress() && (progress()?.total ?? 0) > 1
                    ? `Archiving ${progress()?.done} of ${progress()?.total}…`
                    : `Archive selected (${selected().size})`}
                </Button>
              </View>
            </View>
            <Each of={rows()} key={(row) => row.workspace.id}>
              {(row) => (
                <View class={`flex-row items-center gap-3 py-3 ${isMobileLayout() ? "border-t border-border" : ""}`}>
                  <Checkbox
                    accessibilityLabel={`Select ${row().workspace.name}`}
                    checked={selected().has(row().workspace.id)}
                    disabled={!selectable()}
                    onCheckedChange={() => toggle(row().workspace.id)}
                  />
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="line-clamp-1 text-sm font-medium text-foreground">{row().workspace.name}</Text>
                    <Text class="line-clamp-1 text-xs text-muted-foreground">{row().path}</Text>
                    <If when={note(row())}>{(text) => <Text class="text-xs text-muted-foreground">{text()}</Text>}</If>
                  </View>
                  <Text class="text-xs text-foreground">{size(row())}</Text>
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Archive ${row().workspace.name}`}
                    disabled={busy()}
                    onPress={() => askRow(row())}
                  >
                    Archive
                  </Button>
                </View>
              )}
            </Each>
          </HostCard>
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
    </View>
  );
}

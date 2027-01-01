// Quota limit notice (inline in timeline) and auto-resume scheduling card (above composer).
// Mirrors upstream `vendor/ait/apps/mobile/src/panels/quota-resume.tsx`.

import { cleanup, computed, linkedSignal, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type QuotaFailureInfo,
} from "@/contracts";
import { Badge, Button, Input, SpringReveal, toast } from "@/ui";

import {
  buildQuotaResumeSchedule,
  findScheduledResume,
  formatLocalDateTime,
  formatProviderLabel,
  formatRemaining,
  localTimeLabel,
  parseLocalDateTime,
  suggestedResumeAt,
} from "./quota-resume";

/** Collapsible inline notice staying with the turn that hit the quota limit. */
export function QuotaFailureNotice(props: { readonly message: string }) {
  const expanded = signal(false);

  return (
    <View class="gap-1.5 rounded-(--radius) bg-muted/40 px-3.5 py-2.5">
      <View
        role="button"
        accessibilityLabel="Paused at limit"
        accessibilityState={{ expanded: expanded() }}
        onPress={() => expanded.update((v) => !v)}
        class="flex-row items-center justify-between gap-2"
      >
        <View class="flex-row items-center gap-2">
          <View class="h-1.5 w-1.5 rounded-full bg-warning" />
          <Text class="text-xs font-medium text-foreground">Paused at limit</Text>
        </View>
        <Text class="text-xs text-muted-foreground">{expanded() ? "Hide" : "Details"}</Text>
      </View>
      <If when={expanded()}>
        <Text class="pl-3.5 text-xs text-muted-foreground" style={{ userSelect: "text" }}>
          {props.message}
        </Text>
      </If>
    </View>
  );
}

export interface QuotaResumeCardProps {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly providerId: string;
  readonly failure: QuotaFailureInfo;
}

/** Action card shown above the composer when an agent stopped at a provider quota limit. */
export function QuotaResumeCard(props: QuotaResumeCardProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const now = signal(Date.now());
  const custom = signal(false);
  const busy = signal(false);
  const error = signal<string | null>(null);

  const timer = setInterval(() => now.set(Date.now()), 1000);
  cleanup(() => clearInterval(timer));

  const hostOnline = computed(() => store.hostSnapshot(props.serverId)?.status === "online");
  const supportsSchedules = computed(() => store.hostSnapshot(props.serverId)?.features.schedules === true);
  const schedules = computed(() => store.schedules(props.serverId));

  const scheduled = computed(() =>
    findScheduledResume(schedules(), props.failure.id, props.agentId),
  );

  const defaultRunAt = computed(() => suggestedResumeAt(props.failure, now()));
  const canUseReset = computed(() => defaultRunAt() != null);

  const localTime = linkedSignal(() => {
    const suggested = suggestedResumeAt(props.failure, Date.now());
    return suggested ? formatLocalDateTime(suggested) : "";
  });

  const editing = computed(() => !scheduled() && (custom() || !canUseReset()));
  const plannedIso = computed(() => {
    if (!editing()) return defaultRunAt();
    return parseLocalDateTime(localTime());
  });
  const validPlan = computed(() => {
    const iso = plannedIso();
    return Boolean(iso && Date.parse(iso) > now());
  });

  const titleText = computed(() => {
    const task = scheduled();
    if (task) {
      if (task.nextRunAt == null) return "Resume scheduled";
      if (task.nextRunAt <= now()) return "Due now";
      return `Resuming at ${localTimeLabel(new Date(task.nextRunAt).toISOString(), now())}`;
    }
    return `${formatProviderLabel(props.providerId)} limit reached`;
  });

  const subtitleText = computed(() => {
    const task = scheduled();
    if (task) {
      if (task.nextRunAt == null) return "Paused";
      if (task.nextRunAt <= now()) return null;
      return `in ${formatRemaining(task.nextRunAt - now())}`;
    }
    if (!props.failure.resetsAt) return null;
    const resetMs = Date.parse(props.failure.resetsAt);
    if (!Number.isFinite(resetMs)) return null;
    if (resetMs <= now()) return "Reset time passed";
    return `Resets ${localTimeLabel(props.failure.resetsAt, now())} · in ${formatRemaining(resetMs - now())}`;
  });

  const confirmLabel = computed(() => {
    const iso = plannedIso();
    if (validPlan() && iso) {
      return `Resume ${localTimeLabel(iso, now())}`;
    }
    return "Auto-resume";
  });

  const submit = async () => {
    if (busy() || !hostOnline() || !supportsSchedules() || !props.workspaceId) return;
    const existing = scheduled();
    const planned = plannedIso();
    if (!existing && (!planned || Date.parse(planned) <= Date.now())) return;

    busy.set(true);
    error.set(null);
    try {
      const client =
        props.serverId && props.serverId !== store.activeServerId()
          ? daemon.forServer(props.serverId)
          : daemon;
      if (existing) {
        await client.deleteSchedule(props.serverId, existing.id);
        store.removeSchedule(existing.id);
      } else if (planned) {
        const created = await client.saveSchedule(
          buildQuotaResumeSchedule({
            serverId: props.serverId,
            workspaceId: props.workspaceId,
            agentId: props.agentId,
            quotaFailureId: props.failure.id,
            runAtIso: planned,
          }),
        );
        store.upsertSchedule(created);
        toast.success(`Resume scheduled for ${localTimeLabel(planned, Date.now())}`);
      }
      custom.set(false);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busy.set(false);
    }
  };

  return (
    <If when={hostOnline() && supportsSchedules() && Boolean(props.workspaceId)}>
      <SpringReveal>
        <View
          testID="quota-resume-card"
          class="gap-2.5 rounded-xl border border-border bg-card px-4 py-3"
        >
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <View class="min-w-0 flex-1 gap-0.5">
              <View class="flex-row items-center gap-2">
                <View
                  class={`h-2 w-2 rounded-full ${scheduled() ? "bg-success" : "bg-warning"}`}
                />
                <Text class="truncate text-sm font-medium text-foreground">
                  {titleText()}
                </Text>
                <If when={!scheduled() ? props.failure.window : undefined}>
                  {(win) => (
                    <Badge size="sm" variant="outline">
                      {win()}
                    </Badge>
                  )}
                </If>
              </View>
              <If when={subtitleText()}>
                {(sub) => (
                  <Text class="pl-4 text-xs text-muted-foreground">{sub()}</Text>
                )}
              </If>
            </View>

            <If when={!editing()}>
              <View class="flex-row items-center gap-2">
                <If
                  when={scheduled()}
                  else={
                    <>
                      <If when={canUseReset()}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy()}
                          onPress={() => {
                            custom.set(true);
                            error.set(null);
                          }}
                        >
                          Custom time
                        </Button>
                      </If>
                      <Button
                        size="sm"
                        variant="default"
                        disabled={!validPlan() || busy()}
                        pending={busy()}
                        onPress={() => void submit()}
                      >
                        {confirmLabel()}
                      </Button>
                    </>
                  }
                >
                  <Button
                    size="sm"
                    variant="outline"
                    pending={busy()}
                    onPress={() => void submit()}
                  >
                    Cancel
                  </Button>
                </If>
              </View>
            </If>
          </View>

          <If when={editing()}>
            <View class="gap-2 pt-1">
              <Text class="text-xs text-muted-foreground">Local time (YYYY-MM-DD HH:mm)</Text>
              <View class="flex-row flex-wrap items-center gap-2">
                <View class="min-w-0 flex-1" style={{ minWidth: 180 }}>
                  <Input
                    size="sm"
                    value={localTime()}
                    placeholder="YYYY-MM-DD HH:mm"
                    accessibilityLabel="Resume time"
                    onValueChange={(value) => localTime.set(value)}
                    onSubmit={() => void submit()}
                  />
                </View>
                <If when={canUseReset()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy()}
                    onPress={() => {
                      custom.set(false);
                      error.set(null);
                    }}
                  >
                    Back
                  </Button>
                </If>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!validPlan() || busy()}
                  pending={busy()}
                  onPress={() => void submit()}
                >
                  {confirmLabel()}
                </Button>
              </View>
              <If when={localTime().trim().length > 0 && !validPlan()}>
                <Text class="text-xs text-destructive">Enter a future time (YYYY-MM-DD HH:mm).</Text>
              </If>
            </View>
          </If>

          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>
        </View>
      </SpringReveal>
    </If>
  );
}

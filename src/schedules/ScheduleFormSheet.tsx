import { computed, effect, horizontalSizeClass, platform, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type ScheduleCadence,
  type ScheduleEntry,
  type ScheduleTemplateId,
} from "@/contracts";
import { HostPicker } from "@/hosts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SpringPress,
} from "@/ui";

// ============================================================================
// 5 Built-in Schedule Templates
// ============================================================================

export interface ScheduleTemplateSpec {
  readonly id: ScheduleTemplateId;
  readonly name: string;
  readonly summary: string;
  readonly prompt: string;
  readonly defaultCadence: ScheduleCadence;
}

export const SCHEDULE_TEMPLATES: readonly ScheduleTemplateSpec[] = [
  {
    id: "nightly-test-heal",
    name: "Nightly Test Heal",
    summary: "Run full test suite overnight and propose targeted fixes for flakes.",
    prompt:
      "Run the workspace test suite, identify any newly failing or flaky tests, investigate root causes, and prepare a minimal patch with verification output.",
    defaultCadence: { kind: "cron", expression: "0 2 * * *", timezone: "UTC" },
  },
  {
    id: "pr-gatekeeper",
    name: "PR Gatekeeper",
    summary: "Review open pull requests for CI regressions and missing tests.",
    prompt:
      "Inspect open pull requests in this workspace, check CI statuses and diff hygiene, and post a concise summary of blockers or suggested improvements.",
    defaultCadence: { kind: "every", intervalMinutes: 30 },
  },
  {
    id: "domain-radar",
    name: "Domain Radar",
    summary: "Monitor dependencies, advisories, and upstream breaking changes.",
    prompt:
      "Scan project dependencies and upstream release notes for security advisories or breaking changes affecting this repository, and summarize action items.",
    defaultCadence: { kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC" },
  },
  {
    id: "weekly-work-draft",
    name: "Weekly Work Draft",
    summary: "Draft a structured weekly engineering summary from merged commits and PRs.",
    prompt:
      "Collect merged commits, pull requests, and notable diffs from the past 7 days and draft a crisp weekly engineering update grouped by shipped, in-progress, and risks.",
    defaultCadence: { kind: "cron", expression: "0 17 * * 5", timezone: "UTC" },
  },
  {
    id: "docs-freshness",
    name: "Docs Freshness",
    summary: "Audit README and API docs against recent code changes.",
    prompt:
      "Compare recent changes in source files against documentation and architecture guides, flag outdated sections, and draft focused documentation updates.",
    defaultCadence: { kind: "cron", expression: "0 10 * * 1", timezone: "UTC" },
  },
];

// ============================================================================
// Date/Time, Cron & Cadence Parsing + Next Trigger Preview
// ============================================================================

const COMMON_TIMEZONES: readonly string[] = [
  "UTC",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
  "Europe/Berlin",
];

const EVERY_PRESETS: readonly { label: string; minutes: number }[] = [
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "1h", minutes: 60 },
  { label: "6h", minutes: 360 },
  { label: "24h", minutes: 1440 },
];

const CRON_PRESETS: readonly { label: string; expression: string }[] = [
  { label: "Hourly", expression: "0 * * * *" },
  { label: "Daily 09:00", expression: "0 9 * * *" },
  { label: "Weekdays 09:00", expression: "0 9 * * 1-5" },
  { label: "Weekly Mon 10:00", expression: "0 10 * * 1" },
];

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Format an ISO timestamp or epoch ms as local `YYYY-MM-DD HH:mm` for form inputs. */
export function formatLocalDateTime(value: string | number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Parse local `YYYY-MM-DD HH:mm` into an ISO 8601 datetime string with UTC offset. */
export function parseLocalDateTime(input: string): string | null {
  const trimmed = input.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.toISOString();
}

export function isValidMaxRuns(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return true;
  if (!/^\d+$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n > 0;
}

function defaultOnceDateTime(): string {
  return formatLocalDateTime(Date.now() + 60 * 60_000);
}

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const result = new Set<number>();
  const parts = field.trim().split(",");
  for (const part of parts) {
    if (!part) return null;
    const [rangePart, stepStr] = part.split("/");
    const step = stepStr !== undefined ? Number.parseInt(stepStr, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    if (rangePart === "*") {
      for (let v = min; v <= max; v += step) result.add(v);
      continue;
    }

    const dashIdx = rangePart!.indexOf("-");
    if (dashIdx >= 0) {
      const start = Number.parseInt(rangePart!.slice(0, dashIdx), 10);
      const end = Number.parseInt(rangePart!.slice(dashIdx + 1), 10);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        return null;
      }
      for (let v = start; v <= end; v += step) result.add(v);
      continue;
    }

    const exact = Number.parseInt(rangePart!, 10);
    if (!Number.isInteger(exact) || exact < min || exact > max) return null;
    result.add(exact);
  }
  return result.size > 0 ? result : null;
}

export function validateCronExpression(expression: string): { ok: true } | { ok: false; error: string } {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return { ok: false, error: "Cron expression must have 5 fields: minute hour day month weekday." };
  }
  const mins = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const doms = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const dows = parseCronField(fields[4]!, 0, 6);
  if (!mins || !hours || !doms || !months || !dows) {
    return { ok: false, error: "One or more cron fields contain invalid numbers or ranges." };
  }
  return { ok: true };
}

export function computeNextScheduleRuns(
  cadence: ScheduleCadence,
  count = 3,
  fromMs = Date.now(),
): readonly number[] {
  if (cadence.kind === "once") {
    const ms = Date.parse(cadence.at);
    return Number.isFinite(ms) ? [ms] : [];
  }

  if (cadence.kind === "every") {
    const mins = Math.max(1, cadence.intervalMinutes);
    const stepMs = mins * 60_000;
    const first = Math.ceil(fromMs / 60_000) * 60_000 + stepMs;
    return Array.from({ length: count }, (_, idx) => first + idx * stepMs);
  }

  const fields = cadence.expression.trim().split(/\s+/);
  if (fields.length !== 5) return [];
  const mins = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const doms = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const dows = parseCronField(fields[4]!, 0, 6);
  if (!mins || !hours || !doms || !months || !dows) return [];

  const runs: number[] = [];
  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  // Scan up to 31 days in 1-minute steps (bounded to keep UI instant).
  const maxSteps = 31 * 24 * 60;
  for (let i = 0; i < maxSteps && runs.length < count; i++) {
    const m = cursor.getUTCMinutes();
    const h = cursor.getUTCHours();
    const dom = cursor.getUTCDate();
    const mon = cursor.getUTCMonth() + 1;
    const dow = cursor.getUTCDay();
    if (mins.has(m) && hours.has(h) && doms.has(dom) && months.has(mon) && dows.has(dow)) {
      runs.push(cursor.getTime());
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return runs;
}

export function formatScheduleCadence(cadence: ScheduleCadence): string {
  if (cadence.kind === "once") {
    const ms = Date.parse(cadence.at);
    return Number.isFinite(ms) ? `Once at ${formatTriggerTimestamp(ms)}` : "Once";
  }
  if (cadence.kind === "every") {
    const mins = cadence.intervalMinutes;
    if (mins % 1440 === 0) return `Every ${mins / 1440}d`;
    if (mins % 60 === 0) return `Every ${mins / 60}h`;
    return `Every ${mins}m`;
  }
  return `${cadence.expression} (${cadence.timezone})`;
}

export function formatTriggerTimestamp(ts: number, timezone?: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
  }
}

// ============================================================================
// CadenceEditor
// ============================================================================

export interface CadenceEditorProps {
  readonly value: ScheduleCadence;
  readonly onceText: string;
  readonly onOnceTextChange: (next: string) => void;
  readonly onChange: (next: ScheduleCadence) => void;
}

export function CadenceEditor(props: CadenceEditorProps) {
  const everyMinutesText = computed(() =>
    props.value.kind === "every" ? String(props.value.intervalMinutes) : "60",
  );
  const cronExpr = computed(() =>
    props.value.kind === "cron" ? props.value.expression : "0 9 * * 1-5",
  );
  const timezone = computed(() =>
    props.value.kind === "cron" ? props.value.timezone : "UTC",
  );

  const cronValidation = computed(() =>
    props.value.kind === "cron" ? validateCronExpression(props.value.expression) : { ok: true as const },
  );

  const onceIso = computed(() =>
    props.value.kind === "once" ? parseLocalDateTime(props.onceText) : null,
  );
  const onceValid = computed(() => props.value.kind !== "once" || onceIso() !== null);

  const previewRuns = computed(() => computeNextScheduleRuns(props.value, 3));

  return (
    <View class="gap-3 rounded-md bg-muted p-3.5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-medium text-foreground">Trigger type</Text>
        <SegmentedControl
          size="sm"
          value={props.value.kind}
          onValueChange={(nextKind) => {
            if (nextKind === "once") {
              const text = props.onceText.trim() || defaultOnceDateTime();
              props.onOnceTextChange(text);
              const parsed = parseLocalDateTime(text) ?? new Date(Date.now() + 60 * 60_000).toISOString();
              props.onChange({ kind: "once", at: parsed });
            } else if (nextKind === "every") {
              props.onChange({ kind: "every", intervalMinutes: 60 });
            } else {
              props.onChange({ kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC" });
            }
          }}
        >
          <SegmentedControlItem value="once">Once</SegmentedControlItem>
          <SegmentedControlItem value="every">Interval</SegmentedControlItem>
          <SegmentedControlItem value="cron">Cron</SegmentedControlItem>
        </SegmentedControl>
      </View>

      <If when={props.value.kind === "once"}>
        <View class="gap-1.5">
          <Text class="text-xs text-muted-foreground">Trigger time (YYYY-MM-DD HH:mm, local)</Text>
          <Input
            size="sm"
            value={props.onceText}
            invalid={!onceValid()}
            placeholder="2030-01-01 09:00"
            accessibilityLabel="Trigger time"
            onValueChange={(raw) => {
              props.onOnceTextChange(raw);
              const parsed = parseLocalDateTime(raw);
              if (parsed) props.onChange({ kind: "once", at: parsed });
            }}
          />
          <If when={!onceValid()}>
            <Text class="text-xs text-destructive">
              Use YYYY-MM-DD HH:mm with a valid local time.
            </Text>
          </If>
        </View>
      </If>

      <If when={props.value.kind === "every"}>
        <View class="gap-2.5">
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={EVERY_PRESETS} key={(p) => String(p.minutes)}>
              {(preset) => (
                <Button
                  size="sm"
                  variant={
                    props.value.kind === "every" &&
                    props.value.intervalMinutes === preset().minutes
                      ? "default"
                      : "outline"
                  }
                  onPress={() =>
                    props.onChange({ kind: "every", intervalMinutes: preset().minutes })
                  }
                >
                  {preset().label}
                </Button>
              )}
            </Each>
          </View>

          <View class="flex-row items-center gap-2">
            <Text class="text-xs text-muted-foreground">Every</Text>
            <View class="w-24">
              <Input
                size="sm"
                value={everyMinutesText()}
                accessibilityLabel="Interval minutes"
                onValueChange={(raw) => {
                  const parsed = Number.parseInt(raw.trim(), 10);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    props.onChange({ kind: "every", intervalMinutes: parsed });
                  }
                }}
              />
            </View>
            <Text class="text-xs text-muted-foreground">minute(s)</Text>
          </View>
        </View>
      </If>

      <If when={props.value.kind === "cron"}>
        <View class="gap-2.5">
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={CRON_PRESETS} key={(p) => p.label}>
              {(preset) => (
                <Button
                  size="sm"
                  variant={cronExpr() === preset().expression ? "default" : "outline"}
                  onPress={() =>
                    props.onChange({
                      kind: "cron",
                      expression: preset().expression,
                      timezone: timezone(),
                    })
                  }
                >
                  {preset().label}
                </Button>
              )}
            </Each>
          </View>

          <View class="flex-row gap-2">
            <View class="flex-1 gap-1">
              <Text class="text-xs text-muted-foreground">Cron expression (5 fields)</Text>
              <Input
                size="sm"
                value={cronExpr()}
                invalid={!cronValidation().ok}
                placeholder="0 9 * * 1-5"
                accessibilityLabel="Cron expression"
                onValueChange={(expr) =>
                  props.onChange({
                    kind: "cron",
                    expression: expr,
                    timezone: timezone(),
                  })
                }
              />
            </View>

            <View class="w-40 gap-1">
              <Text class="text-xs text-muted-foreground">Timezone</Text>
              <Select
                value={timezone()}
                onValueChange={(tz) => {
                  if (!tz) return;
                  props.onChange({
                    kind: "cron",
                    expression: cronExpr(),
                    timezone: tz,
                  });
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Timezone" />
                </SelectTrigger>
                <SelectContent>
                  <Each of={COMMON_TIMEZONES} key={(z) => z}>
                    {(tz) => <SelectItem value={tz()}>{tz()}</SelectItem>}
                  </Each>
                </SelectContent>
              </Select>
            </View>
          </View>

          <If when={!cronValidation().ok}>
            <Text class="text-xs text-destructive">
              {!cronValidation().ok ? (cronValidation() as { ok: false; error: string }).error : ""}
            </Text>
          </If>
        </View>
      </If>

      <Separator />

      <View class="gap-1">
        <Text class="text-xs font-medium text-muted-foreground">Next trigger preview</Text>
        <If
          when={previewRuns().length > 0}
          else={<Text class="text-xs text-muted-foreground">Enter a valid cadence to preview.</Text>}
        >
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={previewRuns()} key={(ts) => String(ts)}>
              {(ts) => (
                <Badge size="sm" variant="outline">
                  {formatTriggerTimestamp(ts(), props.value.kind === "cron" ? props.value.timezone : undefined)}
                </Badge>
              )}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}

// ============================================================================
// ScheduleFormSheet
// ============================================================================

type TargetChoice = "new-agent" | "temp-agent" | string;

export interface ScheduleFormSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialEntry?: ScheduleEntry | null;
  readonly initialTemplateId?: ScheduleTemplateId | null;
  readonly defaultServerId?: string | null;
  readonly defaultWorkspaceId?: string | null;
  readonly onSaved?: (entry: ScheduleEntry) => void;
}

export function ScheduleFormSheet(props: ScheduleFormSheetProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  const nameSig = signal("");
  const promptSig = signal("");
  const serverIdSig = signal(store.activeServerId() ?? store.hosts()[0]?.id ?? "");
  const projectIdSig = signal<string>("");
  const workspaceIdSig = signal<string>("");
  const targetChoiceSig = signal<TargetChoice>("new-agent");
  const providerIdSig = signal<string>("");
  const modelIdSig = signal<string>("");
  const thinkingIdSig = signal<string>("");
  const modeIdSig = signal<string>("");
  const startAtTextSig = signal<string>("");
  const expiresAtTextSig = signal<string>("");
  const maxRunsTextSig = signal<string>("");
  const onceTextSig = signal<string>(defaultOnceDateTime());
  const templateIdSig = signal<ScheduleTemplateId | undefined>(undefined);
  const cadenceSig = signal<ScheduleCadence>({ kind: "every", intervalMinutes: 60 });
  const savingSig = signal(false);
  const errorSig = signal<string | null>(null);

  // Reset form fields whenever the modal opens or initial entry/template changes.
  effect(() => {
    if (!props.open) return;
    const existing = props.initialEntry;
    const defaultServer =
      props.defaultServerId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "";
    const defaultWsId = props.defaultWorkspaceId ?? store.activeWorkspaceId() ?? "";
    const initialTemplateId = props.initialTemplateId;

    queueMicrotask(() => {
      errorSig.set(null);

      if (existing) {
        nameSig.set(existing.name);
        promptSig.set(existing.prompt);
        serverIdSig.set(existing.serverId);
        const ws = existing.workspaceId
          ? store.workspaces().find((w) => w.id === existing.workspaceId)
          : undefined;
        projectIdSig.set(existing.projectId ?? ws?.projectId ?? "");
        workspaceIdSig.set(existing.workspaceId ?? "");
        if (existing.targetType === "agent" && existing.targetAgentId) {
          targetChoiceSig.set(existing.targetAgentId);
        } else if (existing.archiveOnFinish) {
          targetChoiceSig.set("temp-agent");
        } else {
          targetChoiceSig.set("new-agent");
        }
        providerIdSig.set(existing.providerId ?? "");
        modelIdSig.set(existing.modelId ?? "");
        thinkingIdSig.set(existing.thinkingOptionId ?? "");
        modeIdSig.set(existing.modeId ?? "");
        startAtTextSig.set(existing.startAt ? formatLocalDateTime(existing.startAt) : "");
        expiresAtTextSig.set(existing.expiresAt ? formatLocalDateTime(existing.expiresAt) : "");
        maxRunsTextSig.set(existing.maxRuns != null ? String(existing.maxRuns) : "");
        onceTextSig.set(
          existing.cadence.kind === "once" ? formatLocalDateTime(existing.cadence.at) : defaultOnceDateTime(),
        );
        templateIdSig.set(existing.templateId);
        cadenceSig.set(existing.cadence);
        return;
      }

      serverIdSig.set(defaultServer);
      const defaultWs = defaultWsId
        ? store.workspaces().find((w) => w.id === defaultWsId && w.serverId === defaultServer)
        : store.workspaces().find((w) => !w.archived && w.serverId === defaultServer);
      projectIdSig.set(defaultWs?.projectId ?? store.projects(defaultServer)[0]?.id ?? "");
      workspaceIdSig.set(defaultWs?.id ?? "");
      targetChoiceSig.set("new-agent");

      const serverProviders = store.providers(defaultServer);
      const firstProvider =
        serverProviders.find((p) => p.status === "available") ?? serverProviders[0];
      providerIdSig.set(firstProvider?.id ?? "");
      modelIdSig.set(firstProvider?.models[0]?.id ?? "");
      thinkingIdSig.set("");
      modeIdSig.set("");
      startAtTextSig.set("");
      expiresAtTextSig.set("");
      maxRunsTextSig.set("");
      onceTextSig.set(defaultOnceDateTime());

      const tpl = initialTemplateId
        ? SCHEDULE_TEMPLATES.find((t) => t.id === initialTemplateId)
        : undefined;
      if (tpl) {
        nameSig.set(tpl.name);
        promptSig.set(tpl.prompt);
        templateIdSig.set(tpl.id);
        cadenceSig.set(tpl.defaultCadence);
      } else {
        nameSig.set("");
        promptSig.set("");
        templateIdSig.set(undefined);
        cadenceSig.set({ kind: "every", intervalMinutes: 60 });
      }
    });
  });

  const projectsForServer = computed(() => store.projects(serverIdSig()));

  const workspacesForServer = computed(() => {
    const sid = serverIdSig();
    const pid = projectIdSig();
    return store
      .workspaces()
      .filter((w) => !w.archived && w.serverId === sid && (!pid || w.projectId === pid));
  });

  const agentsForWorkspace = computed(() => {
    const wid = workspaceIdSig();
    if (!wid) return [];
    return store.agentsForWorkspace(wid, serverIdSig()).filter((a) => a.status !== "archived");
  });

  const isNewAgentTarget = computed(
    () => targetChoiceSig() === "new-agent" || targetChoiceSig() === "temp-agent",
  );

  const providersForServer = computed(() => store.providers(serverIdSig()));

  const modelsForProvider = computed(() => {
    const prov = providersForServer().find((p) => p.id === providerIdSig());
    return prov?.models ?? [];
  });

  const thinkingOptionsForModel = computed(() => {
    const model = modelsForProvider().find((m) => m.id === modelIdSig());
    return model?.thinkingOptions ?? [];
  });

  const availableModes = computed(() => {
    const base = store.agentModes();
    const current = modeIdSig();
    if (current && !base.some((m) => m.id === current)) {
      return [...base, { id: current, label: current }];
    }
    return base;
  });

  const applyTemplate = (tpl: ScheduleTemplateSpec) => {
    nameSig.set(tpl.name);
    promptSig.set(tpl.prompt);
    templateIdSig.set(tpl.id);
    cadenceSig.set(tpl.defaultCadence);
    errorSig.set(null);
  };

  const handleSave = async () => {
    errorSig.set(null);
    const name = nameSig().trim();
    const prompt = promptSig().trim();
    const sid = serverIdSig();
    const wid = workspaceIdSig();
    const choice = targetChoiceSig();
    const cadence = cadenceSig();

    if (!name) {
      errorSig.set("Schedule name is required.");
      return;
    }
    if (!prompt) {
      errorSig.set("Prompt instructions are required.");
      return;
    }
    if (!sid) {
      errorSig.set("Select a target host.");
      return;
    }
    if (!wid) {
      errorSig.set("Select a workspace.");
      return;
    }

    let resolvedCadence: ScheduleCadence = cadence;
    if (cadence.kind === "once") {
      const parsedOnce = parseLocalDateTime(onceTextSig());
      if (!parsedOnce) {
        errorSig.set("Use YYYY-MM-DD HH:mm with a valid local time.");
        return;
      }
      if (!props.initialEntry && Date.parse(parsedOnce) <= Date.now()) {
        errorSig.set("Choose a time in the future.");
        return;
      }
      resolvedCadence = { kind: "once", at: parsedOnce };
    } else if (cadence.kind === "cron") {
      const valid = validateCronExpression(cadence.expression);
      if (!valid.ok) {
        errorSig.set(valid.error);
        return;
      }
    }

    let startAt: string | undefined;
    if (resolvedCadence.kind !== "once" && startAtTextSig().trim()) {
      const parsed = parseLocalDateTime(startAtTextSig());
      if (!parsed) {
        errorSig.set("First trigger: use YYYY-MM-DD HH:mm with a valid local time.");
        return;
      }
      startAt = parsed;
    }

    let expiresAt: string | undefined;
    if (expiresAtTextSig().trim()) {
      const parsed = parseLocalDateTime(expiresAtTextSig());
      if (!parsed) {
        errorSig.set("Stop after: use YYYY-MM-DD HH:mm with a valid local time.");
        return;
      }
      if (startAt && Date.parse(parsed) <= Date.parse(startAt)) {
        errorSig.set("The stop time must be later than the first trigger.");
        return;
      }
      expiresAt = parsed;
    }

    let maxRuns: number | null | undefined;
    if (resolvedCadence.kind !== "once") {
      if (!isValidMaxRuns(maxRunsTextSig())) {
        errorSig.set("Enter a positive whole number or leave empty.");
        return;
      }
      const trimmed = maxRunsTextSig().trim();
      maxRuns = trimmed ? Number(trimmed) : null;
    }

    const isExistingAgent = choice !== "new-agent" && choice !== "temp-agent";
    if (!isExistingAgent && !providerIdSig()) {
      errorSig.set("Select a provider.");
      return;
    }

    const nextRuns = computeNextScheduleRuns(resolvedCadence, 1);
    const entry: ScheduleEntry = {
      id: props.initialEntry?.id ?? `sched-${Date.now()}`,
      serverId: sid,
      projectId: projectIdSig() || undefined,
      workspaceId: wid,
      name,
      prompt,
      status: props.initialEntry?.status ?? "upcoming",
      cadence: resolvedCadence,
      targetType: isExistingAgent ? "agent" : "new-agent",
      targetAgentId: isExistingAgent ? choice : undefined,
      archiveOnFinish: isExistingAgent ? undefined : choice === "temp-agent",
      providerId: isExistingAgent ? undefined : providerIdSig() || undefined,
      modelId: isExistingAgent ? undefined : modelIdSig() || undefined,
      thinkingOptionId: isExistingAgent ? undefined : thinkingIdSig() || undefined,
      modeId: isExistingAgent ? undefined : modeIdSig() || undefined,
      startAt,
      expiresAt,
      maxRuns,
      nextRunAt: nextRuns[0],
      lastRunAt: props.initialEntry?.lastRunAt,
      runs: props.initialEntry?.runs,
      createdAt: props.initialEntry?.createdAt,
      updatedAt: props.initialEntry?.updatedAt,
      templateId: templateIdSig(),
    };

    savingSig.set(true);
    try {
      const saved = await client.saveSchedule(entry);
      store.upsertSchedule(saved);
      props.onSaved?.(saved);
      props.onOpenChange(false);
    } catch (err) {
      errorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      savingSig.set(false);
    }
  };

  const renderFormBody = () => (
    <View class="gap-4">
      <If when={!props.initialEntry}>
        <View class="gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Start from template</Text>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={SCHEDULE_TEMPLATES} key={(t) => t.id}>
              {(tpl) => (
                <SpringPress
                  compact
                  onPress={() => applyTemplate(tpl())}
                  class={`rounded-md border px-2.5 py-1.5 ${
                    templateIdSig() === tpl().id
                      ? "border-primary bg-ait-selected"
                      : "border-ait-divider bg-card hover:bg-ait-hover"
                  }`}
                >
                  <Text class="text-xs font-medium text-foreground">{tpl().name}</Text>
                </SpringPress>
              )}
            </Each>
          </View>
        </View>
      </If>

      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Name</Text>
        <Input
          size="sm"
          value={nameSig()}
          placeholder="Nightly Test Heal"
          accessibilityLabel="Schedule name"
          onValueChange={(v) => nameSig.set(v)}
        />
      </View>

      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Prompt</Text>
        <Input
          size="sm"
          multiline
          grow={4}
          value={promptSig()}
          placeholder="What should the agent do each run?"
          accessibilityLabel="Schedule prompt"
          onValueChange={(v) => promptSig.set(v)}
        />
      </View>

      <View class="flex-row gap-2.5">
        <View class="flex-1 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Host</Text>
          <HostPicker
            value={serverIdSig()}
            onValueChange={(sid) => {
              serverIdSig.set(sid);
              const firstProj = store.projects(sid)[0];
              projectIdSig.set(firstProj?.id ?? "");
              const firstWks = store
                .workspaces()
                .find((w) => !w.archived && w.serverId === sid && (!firstProj || w.projectId === firstProj.id));
              workspaceIdSig.set(firstWks?.id ?? "");
              const firstProv = store.providers(sid)[0];
              providerIdSig.set(firstProv?.id ?? "");
              modelIdSig.set(firstProv?.models[0]?.id ?? "");
              thinkingIdSig.set("");
              targetChoiceSig.set("new-agent");
            }}
          />
        </View>

        <View class="flex-1 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Project</Text>
          <Select
            value={projectIdSig() || null}
            onValueChange={(pid) => {
              const nextPid = pid ?? "";
              projectIdSig.set(nextPid);
              const matching = store
                .workspaces()
                .find((w) => !w.archived && w.serverId === serverIdSig() && (!nextPid || w.projectId === nextPid));
              workspaceIdSig.set(matching?.id ?? "");
              targetChoiceSig.set("new-agent");
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select project" />
            </SelectTrigger>
            <SelectContent>
              <Each of={projectsForServer()} key={(p) => p.id}>
                {(proj) => <SelectItem value={proj().id}>{proj().name}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </View>
      </View>

      <View class="flex-row gap-2.5">
        <View class="flex-1 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Workspace</Text>
          <Select
            value={workspaceIdSig() || null}
            onValueChange={(val) => {
              const nextWid = val ?? "";
              workspaceIdSig.set(nextWid);
              const ws = store.workspaces().find((w) => w.id === nextWid);
              if (ws && !projectIdSig()) projectIdSig.set(ws.projectId);
              if (!isNewAgentTarget()) targetChoiceSig.set("new-agent");
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select a workspace" />
            </SelectTrigger>
            <SelectContent>
              <Each of={workspacesForServer()} key={(w) => w.id}>
                {(wks) => <SelectItem value={wks().id}>{wks().title}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </View>

        <View class="flex-1 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Execution agent</Text>
          <Select
            value={targetChoiceSig()}
            onValueChange={(val) => targetChoiceSig.set(val || "new-agent")}
          >
            <SelectTrigger>
              <SelectValue placeholder="New agent" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="new-agent">New agent</SelectItem>
              <SelectItem value="temp-agent">Temporary agent</SelectItem>
              <Each of={agentsForWorkspace()} key={(a) => a.id}>
                {(agent) => <SelectItem value={agent().id}>{agent().title}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </View>
      </View>

      <If when={isNewAgentTarget()}>
        <View class="gap-2.5">
          <View class="flex-row gap-2.5">
            <View class="flex-1 gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">Provider</Text>
              <Select
                value={providerIdSig() || null}
                onValueChange={(pid) => {
                  const nextPid = pid ?? "";
                  providerIdSig.set(nextPid);
                  const prov = providersForServer().find((p) => p.id === nextPid);
                  modelIdSig.set(prov?.models[0]?.id ?? "");
                  thinkingIdSig.set("");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Default provider" />
                </SelectTrigger>
                <SelectContent>
                  <Each of={providersForServer()} key={(p) => p.id}>
                    {(prov) => <SelectItem value={prov().id}>{prov().name}</SelectItem>}
                  </Each>
                </SelectContent>
              </Select>
            </View>

            <View class="flex-1 gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">Model</Text>
              <Select
                value={modelIdSig() || null}
                onValueChange={(mid) => {
                  modelIdSig.set(mid ?? "");
                  thinkingIdSig.set("");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Default model" />
                </SelectTrigger>
                <SelectContent>
                  <Each of={modelsForProvider()} key={(m) => m.id}>
                    {(model) => <SelectItem value={model().id}>{model().label}</SelectItem>}
                  </Each>
                </SelectContent>
              </Select>
            </View>
          </View>

          <View class="flex-row gap-2.5">
            <View class="flex-1 gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">Thinking</Text>
              <Select
                value={thinkingIdSig() || "__default__"}
                onValueChange={(val) => thinkingIdSig.set(!val || val === "__default__" ? "" : val)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Default" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">Default</SelectItem>
                  <Each of={thinkingOptionsForModel()} key={(opt) => opt.id}>
                    {(opt) => <SelectItem value={opt().id}>{opt().label}</SelectItem>}
                  </Each>
                </SelectContent>
              </Select>
            </View>

            <View class="flex-1 gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">Mode</Text>
              <Select
                value={modeIdSig() || "__default__"}
                onValueChange={(val) => modeIdSig.set(!val || val === "__default__" ? "" : val)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Default mode" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">Default mode</SelectItem>
                  <Each of={availableModes()} key={(m) => m.id}>
                    {(mode) => <SelectItem value={mode().id}>{mode().label}</SelectItem>}
                  </Each>
                </SelectContent>
              </Select>
            </View>
          </View>
        </View>
      </If>

      <CadenceEditor
        value={cadenceSig()}
        onceText={onceTextSig()}
        onOnceTextChange={(raw) => onceTextSig.set(raw)}
        onChange={(next) => cadenceSig.set(next)}
      />

      <If when={cadenceSig().kind !== "once"}>
        <View class="flex-row gap-2.5">
          <View class="flex-1 gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">First trigger (optional)</Text>
            <Input
              size="sm"
              value={startAtTextSig()}
              placeholder="YYYY-MM-DD HH:mm"
              accessibilityLabel="First trigger"
              onValueChange={(v) => startAtTextSig.set(v)}
            />
          </View>

          <View class="flex-1 gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">Stop after (optional)</Text>
            <Input
              size="sm"
              value={expiresAtTextSig()}
              placeholder="YYYY-MM-DD HH:mm"
              accessibilityLabel="Stop after"
              onValueChange={(v) => expiresAtTextSig.set(v)}
            />
          </View>

          <View class="w-28 gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">Max runs</Text>
            <Input
              size="sm"
              value={maxRunsTextSig()}
              placeholder="Unlimited"
              accessibilityLabel="Max runs"
              onValueChange={(v) => maxRunsTextSig.set(v)}
            />
          </View>
        </View>
      </If>

      <If when={errorSig()}>
        {(err) => (
          <View class="rounded-md border border-destructive bg-card p-2.5">
            <Text class="text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>
    </View>
  );

  const renderFooter = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button size="sm" variant="ghost" onPress={() => props.onOpenChange(false)}>
        Cancel
      </Button>
      <Button
        size="sm"
        pending={savingSig()}
        onPress={() => {
          void handleSave();
        }}
      >
        {props.initialEntry ? "Save Changes" : "Create Schedule"}
      </Button>
    </View>
  );

  return (
    <If
      when={isCompact()}
      else={
        <Dialog open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
          <DialogContent width={600}>
            <DialogHeader>
              <DialogTitle>
                {props.initialEntry ? "Edit Schedule" : "New Schedule"}
              </DialogTitle>
              <DialogDescription>Run agents automatically on a schedule.</DialogDescription>
            </DialogHeader>
            {renderFormBody()}
            <DialogFooter>{renderFooter()}</DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
        <SheetContent side="bottom" detents={["large"]}>
          <SheetHeader>
            <SheetTitle>{props.initialEntry ? "Edit Schedule" : "New Schedule"}</SheetTitle>
            <SheetDescription>Run agents automatically on a schedule.</SheetDescription>
          </SheetHeader>
          <View class="px-4 py-2">{renderFormBody()}</View>
          <SheetFooter>{renderFooter()}</SheetFooter>
        </SheetContent>
      </Sheet>
    </If>
  );
}

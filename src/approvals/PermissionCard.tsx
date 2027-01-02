import type { JSX } from "nsh";
import { computed, Scroll, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  InteractionContext,
  type PermissionActionOption,
  type PermissionRequest,
  type ToolCallDetail,
} from "@/contracts";
import { isMobileLayout, desktopLine } from "@/theme";
import {
  ActionBar,
  Badge,
  Button,
  CodeBlock,
  CodeBlockContent,
  ReadingCanvas,
  SpringReveal,
} from "@/ui";

import { answerLocked, PermissionStatus } from "./PermissionStatus";
import { PlanCard } from "./PlanCard";
import { QuestionCard } from "./QuestionCard";

export interface PermissionActions {
  /** Why the last try failed, when the core's own phase does not say it. */
  readonly errorOf: (request: PermissionRequest) => string | null;
  readonly respond: (request: PermissionRequest, payload: Record<string, unknown>) => void;
  readonly checkStatus: (request: PermissionRequest) => void;
}

/**
 * Answers go to the core, which alone decides how far they are (`request.phase`): nothing here
 * times them, keeps a card the core dropped, or unlocks one after a failure.
 */
export function createPermissionActions(agentId: () => string): PermissionActions {
  const daemon = DaemonClientContext();
  const failures = signal<Record<string, string>>({});

  async function run(requestId: string, action: () => Promise<unknown>) {
    failures.update(({ [requestId]: _, ...rest }) => rest);
    try {
      await action();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.update((all) => ({ ...all, [requestId]: message }));
    }
  }

  return {
    errorOf(request) {
      // An unknown outcome has its own text, and an answer on its way has no error yet.
      if (request.phase === "rejected") return request.error ?? failures()[request.id] ?? null;
      if (request.phase === "open") return failures()[request.id] ?? null;
      return null;
    },
    respond(request, payload) {
      void run(request.id, () => daemon.respondPermission(agentId(), request.id, payload));
    },
    checkStatus(request) {
      void run(request.id, () => daemon.checkPermissionStatus(agentId(), request.id));
    },
  };
}

function isDenyOption(opt: PermissionActionOption): boolean {
  const id = opt.id.toLowerCase();
  const label = opt.label.toLowerCase();
  const behavior = opt.payload?.behavior ?? opt.payload?.decision;
  return behavior === "deny" || id === "deny" || id === "reject" || label === "deny";
}

function orderPermissionOptions(
  options: readonly PermissionActionOption[],
): readonly PermissionActionOption[] {
  const denies = options.filter(isDenyOption);
  const secondary = options.filter((o) => !isDenyOption(o) && o.emphasis !== "primary");
  const primary = options.filter((o) => !isDenyOption(o) && o.emphasis === "primary");
  return [...denies, ...secondary, ...primary];
}

function formatUnknownPreview(fields: Record<string, unknown>): {
  readonly lang: "bash" | "json" | "text";
  readonly code: string;
} | null {
  const input = fields.input;
  const output = fields.output;
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as Record<string, unknown>).command === "string" &&
    Object.keys(input as Record<string, unknown>).length === 1 &&
    (output == null || output === "")
  ) {
    return { lang: "bash", code: `$ ${(input as Record<string, unknown>).command as string}` };
  }
  const visible = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null && value !== ""),
  );
  const keys = Object.keys(visible);
  if (keys.length === 0) return null;
  if (keys.length === 1 && keys[0] === "input" && typeof visible.input === "string") {
    return { lang: "text", code: visible.input };
  }
  return { lang: "json", code: JSON.stringify(keys.length === 1 && keys[0] === "input" ? visible.input : visible, null, 2) };
}

/** Compact fallback preview for tool/command approval cards (capped at 200pt). */
function DefaultToolApprovalPreview(props: { readonly detail: ToolCallDetail }) {
  const summaryLines = computed(() => {
    const d = props.detail;
    switch (d.kind) {
      case "shell":
        return {
          lang: "bash" as const,
          code: d.output ? `$ ${d.command}\n${d.output}` : `$ ${d.command}`,
        };
      case "edit":
        return {
          lang: "diff" as const,
          code:
            d.patch ??
            `--- ${d.path}\n${d.oldText ? `- ${d.oldText}\n` : ""}${d.newText ? `+ ${d.newText}` : ""}`,
        };
      case "write":
      case "read":
        return { lang: d.language ?? "text", code: d.content };
      case "search":
        return { lang: "text" as const, code: `${d.mode}: ${d.query}` };
      case "fetch":
        return { lang: "text" as const, code: `${d.url}${d.excerpt ? `\n\n${d.excerpt}` : ""}` };
      case "sub_agent":
        return {
          lang: "text" as const,
          code: d.activities.map((a) => `[${a.tool}] ${a.summary}`).join("\n") || d.title,
        };
      case "worktree_setup":
        return { lang: "text" as const, code: `${d.step}${d.output ? `\n${d.output}` : ""}` };
      case "plain_text":
        return { lang: "text" as const, code: d.text };
      case "unknown":
        return formatUnknownPreview(d.fields);
    }
  });

  return (
    <If when={summaryLines()}>
      {(lines) => (
        <CodeBlock size="sm" class={isMobileLayout() ? "border-0 bg-ait-card-header" : undefined}>
          <CodeBlockContent wrap language={lines().lang} style={{ maxHeight: 200 }}>
            {lines().code}
          </CodeBlockContent>
        </CodeBlock>
      )}
    </If>
  );
}

export interface PermissionRequestCardProps {
  readonly request: PermissionRequest;
  readonly errorMessage?: string | null;
  readonly compact?: boolean;
  /** Optional inline actions placed on the left of the compact button row (e.g. TaskCard Stop). */
  readonly leadingActions?: JSX.Element;
  readonly onRespond: (payload: Record<string, unknown>, option?: PermissionActionOption) => void;
  readonly onCheckStatus?: () => void;
  readonly onViewSession?: () => void;
  readonly renderToolDetail?: (detail: ToolCallDetail) => JSX.Element;
}

/**
 * Three-way approval card dispatcher:
 * - `"question"` with readable questions -> `QuestionCard`
 * - `"plan"` -> `PlanCard`
 * - everything else -> the approval card with risk highlight, cwd, capped detail preview, and tiered buttons.
 */
export function PermissionRequestCard(props: PermissionRequestCardProps) {
  const interaction = InteractionContext();
  // The questionnaire belongs to the core; unreadable questions fall back to the request's buttons.
  const flow =
    props.request.kind === "question"
      ? (interaction?.session(props.request.agentId).question(props.request.id) ?? null)
      : null;

  const isLocked = computed(() => answerLocked(props.request.phase));
  const cardWidth = signal(600);
  const narrowCard = computed(() => isMobileLayout() || cardWidth() < 440);

  const resolvedOptions = computed<readonly PermissionActionOption[]>(() => {
    if (props.request.options.length > 0) return props.request.options;
    return [
      {
        id: "accept",
        label: "Accept",
        emphasis: "primary",
        payload: { decision: "allow", scope: "once" },
      },
      {
        id: "deny",
        label: "Deny",
        emphasis: "ghost",
        payload: { decision: "deny" },
      },
    ];
  });

  const orderedOptions = computed<readonly PermissionActionOption[]>(() =>
    orderPermissionOptions(resolvedOptions()),
  );

  // For narrow two-row layout (SPEC.md): secondary options share row 1, primary owns row 2 full width.
  const splitOptions = computed(() => {
    const all = orderedOptions();
    if (all.length <= 1) return { secondary: [] as readonly PermissionActionOption[], primary: all[0] ?? null };
    const primaryIdx = all.findIndex((o) => !isDenyOption(o) && (o.emphasis === "primary" || o.emphasis === "destructive"));
    const idx = primaryIdx >= 0 ? primaryIdx : all.length - 1;
    return {
      secondary: all.filter((_, i) => i !== idx),
      primary: all[idx] ?? null,
    };
  });

  function mapVariant(opt: PermissionActionOption) {
    if (isDenyOption(opt)) return "secondary" as const;
    if (props.compact && opt.emphasis === "primary") return "secondary" as const;
    switch (opt.emphasis) {
      case "primary":
        return "default" as const;
      case "outline":
        return "outline" as const;
      case "destructive":
        return "destructive" as const;
      default:
        return "secondary" as const;
    }
  }

  const headerContent = () => (
    <View class="flex-row items-center justify-between gap-3">
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <If when={!props.compact || props.request.bypassSafetyCheck}>
          <View
            class={`h-2 w-2 shrink-0 rounded-full ${
              props.request.bypassSafetyCheck ? "bg-destructive" : "bg-warning"
            }`}
          />
        </If>
        <Text
          class="min-w-0 flex-1 text-sm font-medium text-foreground"
          style={{ numberOfLines: props.compact ? 2 : 1 }}
        >
          {props.request.title}
        </Text>
      </View>
      <If when={props.request.bypassSafetyCheck}>
        <Badge size="sm" tone="destructive">
          Elevated
        </Badge>
      </If>
    </View>
  );

  const actionButtons = () => (
    <If
      when={props.compact}
      else={
        <If
          when={narrowCard() && splitOptions().primary != null}
          else={
            <ActionBar class="gap-3 pt-1">
              <Each of={orderedOptions()} key={(opt) => opt.id}>
                {(opt) => (
                  <Button
                    size="md"
                    variant={mapVariant(opt())}
                    disabled={isLocked()}
                    onPress={() => props.onRespond(opt().payload, opt())}
                  >
                    {opt().label}
                  </Button>
                )}
              </Each>
            </ActionBar>
          }
        >
          <View class="gap-2.5 pt-1">
            <If when={splitOptions().secondary.length > 0}>
              <View class="flex-row items-center gap-2.5">
                <Each of={splitOptions().secondary} key={(opt) => opt.id}>
                  {(opt) => (
                    <Button
                      size="md"
                      pill={isMobileLayout()}
                      variant={mapVariant(opt())}
                      class="flex-1"
                      disabled={isLocked()}
                      onPress={() => props.onRespond(opt().payload, opt())}
                    >
                      {opt().label}
                    </Button>
                  )}
                </Each>
              </View>
            </If>
            <If when={splitOptions().primary}>
              {(primary) => (
                <Button
                  size="md"
                  pill={isMobileLayout()}
                  variant={mapVariant(primary())}
                  class="w-full"
                  disabled={isLocked()}
                  onPress={() => props.onRespond(primary().payload, primary())}
                >
                  {primary().label}
                </Button>
              )}
            </If>
          </View>
        </If>
      }
    >
      <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
        <If when={props.leadingActions}>{(leading) => leading()}</If>
        <View class="flex-1" />
        <View class="flex-row flex-wrap items-center gap-1.5">
          <Each of={orderedOptions()} key={(opt) => opt.id}>
            {(opt) => (
              <Button
                size="sm"
                variant={mapVariant(opt())}
                disabled={isLocked()}
                onPress={() => props.onRespond(opt().payload, opt())}
              >
                {opt().label}
              </Button>
            )}
          </Each>
        </View>
      </View>
    </If>
  );

  const detailsBody = () => (
    <>
      <If when={props.request.reason}>
        {(reason) => <Text class="text-xs text-muted-foreground">{reason()}</Text>}
      </If>

      {/* Safety bypass warning */}
      <If when={props.request.bypassSafetyCheck}>
        <Text class="text-xs text-destructive">
          Claude Code safety check: this still needs your approval in Bypass mode.
        </Text>
      </If>

      {/* Working directory */}
      <If when={props.request.cwd}>
        {(cwd) => (
          <View class="flex-row items-center gap-2">
            <Text class="text-xs text-muted-foreground">cwd</Text>
            <Text
              class="min-w-0 flex-1 text-xs font-mono text-muted-foreground"
              style={{ numberOfLines: 1 }}
            >
              {cwd()}
            </Text>
          </View>
        )}
      </If>

      {/* Capped-height (200pt) detail preview */}
      <If when={props.request.toolDetail}>
        {(detail) => (
          <Scroll style={{ maxHeight: 200 }}>
            {props.renderToolDetail ? (
              props.renderToolDetail(detail())
            ) : (
              <DefaultToolApprovalPreview detail={detail()} />
            )}
          </Scroll>
        )}
      </If>

      <PermissionStatus
        phase={props.request.phase}
        errorMessage={props.errorMessage}
        onCheckStatus={props.onCheckStatus}
        onViewSession={props.onViewSession}
      />

      {actionButtons()}
    </>
  );

  return (
    <If
      when={flow == null}
      else={
        <QuestionCard
          flow={flow!}
          title={props.request.title}
          reason={props.request.reason}
          onCheckStatus={props.onCheckStatus}
          onViewSession={props.onViewSession}
        />
      }
    >
      <If
        when={props.request.kind === "plan"}
        else={
          <If
            when={props.compact}
            else={
              <SpringReveal from="up" distance={6}>
                <ReadingCanvas
                  variant="elevated"
                  onLayout={({ bounds }) => {
                    const w = Math.round(bounds.size.width);
                    if (w > 0) cardWidth.set(w);
                  }}
                  class={`${
                    isMobileLayout()
                      ? "rounded-[20px] overflow-hidden"
                      : "rounded-xl overflow-hidden"
                  } ${props.request.bypassSafetyCheck ? "border-destructive" : ""}`}
                >
                  <View
                    class={
                      isMobileLayout()
                        ? `min-h-[48px] justify-center ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-5 py-3.5`
                        : `min-h-[48px] justify-center ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-4 py-3`
                    }
                  >
                    {headerContent()}
                  </View>
                  <View
                    class={
                      isMobileLayout()
                        ? "gap-3.5 px-5 pt-3.5 pb-5"
                        : "gap-3 px-4 pt-3 pb-4"
                    }
                  >
                    {detailsBody()}
                  </View>
                </ReadingCanvas>
              </SpringReveal>
            }
          >
            <View class="gap-2 pt-1.5">
              {headerContent()}
              {detailsBody()}
            </View>
          </If>
        }
      >
        <PlanCard
          request={props.request}
          errorMessage={props.errorMessage}
          onRespond={props.onRespond}
          onCheckStatus={props.onCheckStatus}
          onViewSession={props.onViewSession}
        />
      </If>
    </If>
  );
}

export interface PermissionQueuePanelProps {
  readonly agentId: string;
  readonly compact?: boolean;
  readonly leadingActions?: JSX.Element;
  readonly onViewSession?: () => void;
  readonly renderToolDetail?: (detail: ToolCallDetail) => JSX.Element;
}

/** The approval queue of an agent: the requests the core holds, in order. */
export function PermissionQueuePanel(props: PermissionQueuePanelProps) {
  const store = AitStoreContext();
  const actions = createPermissionActions(() => props.agentId);
  const requests = computed(() => store.pendingPermissions(props.agentId));

  return (
    <If when={requests().length > 0}>
      <View class="gap-2.5">
        <Each of={requests()} key={(request) => request.id}>
          {(request, index) => (
            <PermissionRequestCard
              request={request()}
              compact={props.compact}
              leadingActions={index() === requests().length - 1 ? props.leadingActions : undefined}
              errorMessage={actions.errorOf(request())}
              onRespond={(payload) => actions.respond(request(), payload)}
              onCheckStatus={() => actions.checkStatus(request())}
              onViewSession={props.onViewSession}
              renderToolDetail={props.renderToolDetail}
            />
          )}
        </Each>
      </View>
    </If>
  );
}

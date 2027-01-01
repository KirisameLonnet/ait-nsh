// Per-agent session and turn statistics (original `components/agent-statistics.tsx`).
// Data comes exclusively from `agent.statistics.get.request`; any field the Host omits or returns
// as `null` is not shown.

import { computed, Loading, resource, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button, Separator, Spinner } from "@/ui";

import {
  type AgentGenerationRate,
  type AgentStatisticsData,
  useAgentStatisticsPort,
} from "./agent-statistics-port";

export function generationRate(sample: AgentGenerationRate): string {
  return `≈ ${((sample.tokens * 1000) / sample.elapsedMs).toFixed(1)} tok/s`;
}

function seconds(value: number | null): string | null {
  return value == null ? null : `${(value / 1000).toFixed(2)} s`;
}

function cacheHitShare(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): number | null {
  const total = inputTokens + cacheReadTokens + cacheWriteTokens;
  return total > 0 ? cacheReadTokens / total : null;
}

type Mark = "fresh" | "read" | "write";

function StatRow(props: {
  readonly label: string;
  readonly value: string | number | null;
  readonly mark?: Mark;
}) {
  const dotClass = () => {
    if (props.mark === "fresh") return "h-2 w-2 rounded-sm bg-chart-1";
    if (props.mark === "read") return "h-2 w-2 rounded-sm bg-success";
    if (props.mark === "write") return "h-2 w-2 rounded-sm bg-warning";
    return "";
  };

  const formatted = () =>
    typeof props.value === "number" ? props.value.toLocaleString() : props.value ?? "";

  return (
    <If when={props.value != null}>
      <View class="flex-row items-center gap-2">
        <If when={props.mark}>
          <View class={dotClass()} />
        </If>
        <Text class="flex-1 text-xs text-muted-foreground">{props.label}</Text>
        <Text class="shrink text-right text-xs text-foreground">{formatted()}</Text>
      </View>
    </If>
  );
}

function Breakdown(props: { readonly data: AgentStatisticsData }) {
  const data = () => props.data;
  const buckets = computed(() => {
    const d = data();
    if (d.inputTokens == null || d.cacheReadTokens == null || d.cacheWriteTokens == null) {
      return null;
    }
    return {
      inputTokens: d.inputTokens,
      cacheReadTokens: d.cacheReadTokens,
      cacheWriteTokens: d.cacheWriteTokens,
    };
  });
  const totalInput = computed(() => {
    const b = buckets();
    if (!b) return null;
    const sum = b.inputTokens + b.cacheReadTokens + b.cacheWriteTokens;
    return Number.isSafeInteger(sum) ? sum : null;
  });
  const share = computed(() => {
    const b = buckets();
    if (!b || totalInput() == null || data().partial) return null;
    return cacheHitShare(b.inputTokens, b.cacheReadTokens, b.cacheWriteTokens);
  });
  const prefix = () => (data().partial ? "≥ " : "");
  const count = (n: number | null, partial = data().partial): string | null =>
    n == null ? null : `${partial ? "≥ " : ""}${n.toLocaleString()}`;
  const requestRate = computed(() => {
    const d = data();
    if (!d.requestDurationMs || d.turnOutputTokens == null || !d.turnRequests) return null;
    return `${((d.turnOutputTokens * 1000) / d.requestDurationMs).toFixed(1)} tok/s`;
  });
  const samples = computed(() => {
    const d = data();
    if (d.generation && d.turnRequests && d.generation.requests < d.turnRequests) {
      return ` (${d.generation.requests}/${d.turnRequests})`;
    }
    return "";
  });
  const allTokensMissing = computed(() => {
    const d = data();
    return (
      d.inputTokens == null &&
      d.cacheReadTokens == null &&
      d.cacheWriteTokens == null &&
      d.outputTokens == null
    );
  });
  const showNoSpeed = computed(() => {
    const d = data();
    return (
      !d.generation &&
      !requestRate() &&
      !d.running &&
      d.turnOutputTokens != null &&
      d.turnOutputTokens > 0
    );
  });

  return (
    <View class="gap-1.5">
      <Text class="text-xs font-medium text-foreground">Current session</Text>
      <If when={data().partial && !data().running}>
        <Text class="text-xs text-muted-foreground">Partial usage</Text>
      </If>
      <StatRow label="Calls" value={data().calls} />
      <StatRow label="Requests" value={count(data().requests)} />
      <StatRow label="Total input" value={count(totalInput())} />

      <If when={buckets() && totalInput() && !data().partial}>
        <View class="my-1 h-2 flex-row gap-0.5 overflow-hidden rounded-sm">
          <If when={(buckets()?.inputTokens ?? 0) > 0}>
            <View class="bg-chart-1" style={{ flex: buckets()?.inputTokens ?? 1 }} />
          </If>
          <If when={(buckets()?.cacheReadTokens ?? 0) > 0}>
            <View class="bg-success" style={{ flex: buckets()?.cacheReadTokens ?? 1 }} />
          </If>
          <If when={(buckets()?.cacheWriteTokens ?? 0) > 0}>
            <View class="bg-warning" style={{ flex: buckets()?.cacheWriteTokens ?? 1 }} />
          </If>
        </View>
      </If>

      <StatRow label="Uncached input" value={count(data().inputTokens)} mark="fresh" />
      <StatRow
        label="Cache read"
        value={
          share() == null
            ? count(data().cacheReadTokens)
            : `${count(data().cacheReadTokens)} (${(share()! * 100).toFixed(1)}%)`
        }
        mark="read"
      />
      <StatRow label="Cache write" value={count(data().cacheWriteTokens)} mark="write" />
      <If when={data().cacheWriteTokens != null && (data().cacheWrite1hTokens ?? 0) > 0}>
        <StatRow label="Of which 1h writes" value={count(data().cacheWrite1hTokens)} />
      </If>
      <StatRow label="Output" value={count(data().outputTokens)} />
      <StatRow label="Of which reasoning" value={count(data().reasoningTokens)} />

      <If when={allTokensMissing()}>
        <Text class="text-xs text-muted-foreground">Token counts unavailable</Text>
      </If>

      <StatRow
        label="Reported cost"
        value={
          data().reportedCostUsd == null
            ? null
            : `${prefix()}$${data().reportedCostUsd!.toFixed(4)}`
        }
      />
      <StatRow
        label="Subagents (separate)"
        value={count(data().childTokens, data().running || (data().childPartial ?? data().partial))}
      />

      <Separator />
      <Text class="text-xs font-medium text-foreground">
        {data().running ? "In progress" : "Last turn"}
      </Text>
      <If
        when={data().generation}
        else={<StatRow label="Request rate incl. wait" value={requestRate()} />}
      >
        {(gen) => (
          <StatRow
            label={`${gen().contentOnly ? "Content speed" : "Generation speed"}${samples()}`}
            value={generationRate(gen())}
          />
        )}
      </If>
      <StatRow label="First token" value={seconds(data().firstTokenMs)} />
      <StatRow label="First text (host)" value={seconds(data().firstTextMs)} />
      <StatRow label="Turn duration" value={seconds(data().durationMs)} />
      <If when={showNoSpeed()}>
        <Text class="text-xs text-muted-foreground">
          Too few timing samples to estimate generation speed.
        </Text>
      </If>
    </View>
  );
}

export interface AgentStatisticsProps {
  readonly serverId: string;
  readonly agentId: string;
}

export function AgentStatistics(props: AgentStatisticsProps) {
  const port = useAgentStatisticsPort();
  const store = AitStoreContext();

  const online = computed(() => store.hostSnapshot(props.serverId)?.status === "online");
  const supported = computed(
    () => Boolean(port && props.serverId && props.agentId && port.supports(props.serverId, "agentStatistics")),
  );
  const agentKey = computed(() => {
    const agent = store.agentById(props.agentId, props.serverId);
    return agent ? `${agent.status}:${agent.updatedAt}` : "";
  });

  const stats = resource(
    () =>
      port && online() && supported()
        ? `${props.serverId}\n${props.agentId}\n${agentKey()}`
        : null,
    async (): Promise<AgentStatisticsData> => port!.get(props.serverId, props.agentId),
  );

  return (
    <If when={props.agentId && supported() && online()}>
      <View class="gap-1.5" style={{ minWidth: 200 }}>
        <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
          <If
            when={stats.error()}
            else={
              <If
                when={stats()}
                else={<Text class="text-xs text-muted-foreground">Statistics unavailable</Text>}
              >
                {(data) => (
                  <If
                    when={data().calls > 0}
                    else={<Text class="text-xs text-muted-foreground">Token counts unavailable</Text>}
                  >
                    <Breakdown data={data()} />
                  </If>
                )}
              </If>
            }
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-xs text-muted-foreground">Statistics unavailable</Text>
              <Button size="sm" variant="ghost" onPress={() => stats.refetch()}>
                Retry
              </Button>
            </View>
          </If>
        </Loading>
      </View>
    </If>
  );
}

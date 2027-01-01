import { Clipboard, computed, signal, Text, token, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type AgentContextUsage,
  type TimelineExportFormat,
  type TimelineExportScope,
} from "@/contracts";
import { Button, Progress, Spinner, toast } from "@/ui";
import { AgentStatistics, formatWindowMetric, usageWindowPercent } from "@/usage";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

function formatCost(usd: number): string {
  return `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;
}

export interface TimelineExportProps {
  readonly serverId: string;
  readonly agentId: string;
}

/** Export only committed display history; never invoke the provider or read runtime editor state. */
export function TimelineExport(props: TimelineExportProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const formatSig = signal<TimelineExportFormat>("markdown");
  const scopeSig = signal<TimelineExportScope>("conversation");
  const statusSig = signal<"idle" | "downloading" | "complete" | "cancelled" | "error">("idle");
  const bytesWrittenSig = signal(0);
  const totalBytesSig = signal(0);
  const errorSig = signal<string | null>(null);
  const savedPathSig = signal<string | null>(null);
  const savedFileNameSig = signal<string | null>(null);

  let activeDownloadId: string | undefined;
  let activeToken: string | undefined;
  let cancelledLocally = false;

  const snapshot = computed(() => store.hostSnapshot(props.serverId));
  const supported = computed(() => snapshot()?.features.agentTimelineExport === true);
  const online = computed(() => snapshot()?.status === "online");
  const available = computed(() => supported() && online());
  const busy = computed(() => statusSig() === "downloading");
  const percent = computed(() => {
    const total = totalBytesSig();
    if (total <= 0) return 0;
    return Math.min(100, Math.round((bytesWrittenSig() / total) * 100));
  });

  function clientForHost() {
    return props.serverId && props.serverId !== store.activeServerId()
      ? daemon.forServer(props.serverId)
      : daemon;
  }

  async function start() {
    if (!available() || busy()) return;
    const downloadId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    activeDownloadId = downloadId;
    activeToken = undefined;
    cancelledLocally = false;
    statusSig.set("downloading");
    bytesWrittenSig.set(0);
    totalBytesSig.set(0);
    errorSig.set(null);
    savedPathSig.set(null);
    savedFileNameSig.set(null);
    try {
      const result = await clientForHost().exportTimeline(props.agentId, {
        format: formatSig(),
        scope: scopeSig(),
        downloadId,
        onProgress: (progress) => {
          if (cancelledLocally || activeDownloadId !== downloadId) return;
          bytesWrittenSig.set(progress.bytesWritten);
          totalBytesSig.set(progress.totalBytes);
        },
      });
      activeToken = result.token;
      if (cancelledLocally || activeDownloadId !== downloadId) {
        if (result.token) {
          await clientForHost().cancelTimelineExport?.(props.agentId, result.token, downloadId);
        }
        statusSig.set("cancelled");
        return;
      }
      savedFileNameSig.set(result.fileName);
      savedPathSig.set(result.path ?? null);
      statusSig.set("complete");
      toast.success(`Exported ${result.fileName}`);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (cancelledLocally || code === "core_cancelled") {
        statusSig.set("cancelled");
      } else {
        statusSig.set("error");
        errorSig.set(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (activeDownloadId === downloadId) {
        activeDownloadId = undefined;
        activeToken = undefined;
      }
    }
  }

  function cancel() {
    if (!busy()) return;
    cancelledLocally = true;
    const dl = activeDownloadId;
    const tok = activeToken;
    statusSig.set("cancelled");
    void clientForHost().cancelTimelineExport?.(props.agentId, tok, dl);
  }

  function copyPath() {
    const path = savedPathSig();
    if (!path) return;
    void Clipboard.writeText(path).then(() => toast.success("Copied path"));
  }

  const scopes: readonly { readonly value: TimelineExportScope; readonly label: string }[] = [
    { value: "conversation", label: "Conversation only" },
    { value: "timeline", label: "Whole saved Timeline" },
  ];
  const formats: readonly { readonly value: TimelineExportFormat; readonly label: string }[] = [
    { value: "markdown", label: "Markdown (.md)" },
    { value: "html", label: "HTML (.html)" },
  ];

  return (
    <View class="gap-2.5 border-t border-border pt-3">
      <Text class="text-sm font-medium text-foreground">Export session</Text>
      <Text class="text-xs text-muted-foreground">
        Saved history only. Conversation includes user, assistant and voice transcripts. Timeline
        also includes saved cards. Maximum 16 MiB.
      </Text>
      <If
        when={available()}
        else={
          <Text class="text-xs text-muted-foreground">
            Export unavailable. Connect to a host that supports timeline exports.
          </Text>
        }
      >
        <View class="flex-row flex-wrap gap-2">
          <Each of={scopes} key={(item) => item.value}>
            {(item) => (
              <Button
                size="sm"
                variant={scopeSig() === item().value ? "secondary" : "outline"}
                role="radio"
                accessibilityState={{ checked: scopeSig() === item().value }}
                disabled={busy()}
                onPress={() => scopeSig.set(item().value)}
              >
                {item().label}
              </Button>
            )}
          </Each>
        </View>
        <View class="flex-row flex-wrap gap-2">
          <Each of={formats} key={(item) => item.value}>
            {(item) => (
              <Button
                size="sm"
                variant={formatSig() === item().value ? "secondary" : "outline"}
                role="radio"
                accessibilityState={{ checked: formatSig() === item().value }}
                disabled={busy()}
                onPress={() => formatSig.set(item().value)}
              >
                {item().label}
              </Button>
            )}
          </Each>
        </View>
        <View class="flex-row items-center gap-2">
          <Button size="sm" variant="default" disabled={busy()} onPress={() => void start()}>
            Export and download
          </Button>
          <If when={busy()}>
            <Button size="sm" variant="ghost" onPress={cancel}>
              Cancel export
            </Button>
          </If>
        </View>
        <If when={busy()}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Spinner diameter={12} tint={token("muted-foreground")} />
                <Text class="text-xs text-muted-foreground">Exporting…</Text>
              </View>
              <If when={totalBytesSig() > 0}>
                <Text class="text-xs font-mono text-muted-foreground">
                  {`${formatBytes(bytesWrittenSig())} / ${formatBytes(totalBytesSig())} (${percent()}%)`}
                </Text>
              </If>
            </View>
            <If when={totalBytesSig() > 0}>
              <View class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <View class="h-full bg-primary" style={{ width: `${percent()}%` }} />
              </View>
            </If>
          </View>
        </If>
        <If when={statusSig() === "complete" && savedFileNameSig()}>
          {(name) => (
            <View class="gap-1.5">
              <Text class="text-xs text-foreground">{`Saved ${name()}`}</Text>
              <If when={savedPathSig()}>
                {(path) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="min-w-0 flex-1 text-xs font-mono text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {path()}
                    </Text>
                    <Button size="sm" variant="ghost" onPress={copyPath}>
                      Copy path
                    </Button>
                  </View>
                )}
              </If>
            </View>
          )}
        </If>
        <If when={statusSig() === "cancelled"}>
          <Text class="text-xs text-muted-foreground">Export cancelled.</Text>
        </If>
        <If when={statusSig() === "error" && errorSig()}>
          {(err) => (
            <Text role="alert" class="text-xs text-destructive">
              {err()}
            </Text>
          )}
        </If>
      </If>
    </View>
  );
}

export interface ContextWindowDetailsProps {
  readonly serverId: string;
  readonly agentId: string;
  readonly context: AgentContextUsage | null;
  /** False under a sheet's own title: the block then fills the sheet. */
  readonly titled?: boolean;
}

/** What the context window meter opens: usage summary and session timeline export. */
export function ContextWindowDetails(props: ContextWindowDetailsProps) {
  const store = AitStoreContext();
  const remaining = computed(() => {
    const ctx = props.context;
    if (!ctx) return 0;
    return Math.max(0, ctx.maxTokens - ctx.usedTokens);
  });
  const quota = () => {
    const providerId = store.agentById(props.agentId, props.serverId)?.providerId;
    return store.usageReports(props.serverId).filter((report) => report.providerId === providerId);
  };

  return (
    <View
      class="gap-3 p-1"
      style={props.titled === false ? undefined : { minWidth: 260, maxWidth: 340 }}
    >
      <View class="gap-1">
        <If when={props.titled !== false}>
          <Text class="text-sm font-medium text-foreground">Context window</Text>
        </If>
        <If
          when={props.context}
          else={<Text class="text-xs text-muted-foreground">No context window data yet.</Text>}
        >
          {(ctx) => (
            <View class="gap-0.5">
              <Text class="text-sm text-foreground">{`${Math.round(ctx().percent)}% used`}</Text>
              <Text class="text-xs text-muted-foreground">
                {`${formatTokenCount(ctx().usedTokens)} / ${formatTokenCount(ctx().maxTokens)} tokens`}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {`${remaining().toLocaleString()} remaining`}
              </Text>
              <If when={ctx().costUsd != null}>
                <Text class="text-xs text-muted-foreground">
                  {`Session cost ${formatCost(ctx().costUsd ?? 0)}`}
                </Text>
              </If>
            </View>
          )}
        </If>
      </View>
      <Each of={quota()} key={(report) => report.providerId}>
        {(report) => (
          <If when={report().windows.length > 0}>
            <View class="gap-2">
              <Text class="text-sm font-medium text-foreground">
                {`${report().providerName} limits`}
              </Text>
              <Each of={report().windows} key={(win) => win.id}>
                {(win) => (
                  <View class="gap-1">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="min-w-0 truncate text-xs text-foreground">{win().label}</Text>
                      <Text class="text-xs text-muted-foreground">
                        {formatWindowMetric(win(), false)}
                      </Text>
                    </View>
                    <Progress
                      value={Math.round(usageWindowPercent(win()))}
                      trackClass="h-1 rounded-full bg-border"
                      indicatorClass="h-1 rounded-full bg-primary"
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        )}
      </Each>
      <AgentStatistics serverId={props.serverId} agentId={props.agentId} />
      <TimelineExport serverId={props.serverId} agentId={props.agentId} />
    </View>
  );
}

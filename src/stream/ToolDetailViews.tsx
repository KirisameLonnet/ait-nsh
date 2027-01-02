import { computed, Image, openUrl, Scroll, signal, Text, token, View } from "nsh";

import {
  AitStoreContext,
  type PanelHostZone,
  type ToolCallDetail,
  type ToolCallStatus,
  type WorkspaceTabTarget,
} from "@/contracts";
import { effectiveMonoFontFamily, isMobileLayout } from "@/theme";
import {
  Badge,
  Button,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
  DiffView,
  Editor,
  ReadingCanvas,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Spinner,
} from "@/ui";

export interface ToolDetailHandlers {
  readonly agentId?: string;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

export interface ToolDetailBodyProps extends ToolDetailHandlers {
  readonly detail: ToolCallDetail;
  /** Maximum height for embedded editors/diffs/scroll areas (default `320`). */
  readonly maxHeight?: number;
  /** Omit redundant header/cwd when an enclosing approval card already renders them. */
  readonly hideHeader?: boolean;
}

function inferLanguageFromPath(path: string, explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit;
  const name = path.split("/").pop() ?? path;
  return name || "text";
}

function formatFieldValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function humanizeFieldKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return key;
  return `${spaced[0]!.toUpperCase()}${spaced.slice(1)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractPureShellCommand(fields: Record<string, unknown>): string | null {
  const input = fields.input;
  const output = fields.output;
  if (output !== undefined && output !== null && output !== "") return null;
  if (!isPlainRecord(input) || typeof input.command !== "string") return null;
  // Any other argument shows too: an approval hides nothing.
  if (Object.keys(input).length !== 1) return null;
  return input.command;
}

interface UnknownFieldRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

function collectUnknownRows(fields: Record<string, unknown>): readonly UnknownFieldRow[] {
  const rows: UnknownFieldRow[] = [];
  const pushValue = (prefix: string, label: string, value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    if (isPlainRecord(value)) {
      const subEntries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== "");
      if (subEntries.length === 0) return;
      for (const [k, v] of subEntries) {
        rows.push({
          key: `${prefix}.${k}`,
          label: humanizeFieldKey(k),
          value: formatFieldValue(v),
        });
      }
      return;
    }
    rows.push({ key: prefix, label, value: formatFieldValue(value) });
  };
  for (const [k, v] of Object.entries(fields)) {
    pushValue(k, humanizeFieldKey(k), v);
  }
  return rows;
}

function statusDotClass(status?: ToolCallStatus): string {
  switch (status) {
    case "error":
      return "bg-destructive";
    case "running":
      return "bg-primary";
    case "pending":
      return "bg-muted-foreground/50";
    default:
      return "bg-muted-foreground";
  }
}

/**
 * Dedicated renderers for all 10 `ToolCallDetail` kinds:
 * `shell`, `edit`, `write`, `read`, `search`, `fetch`, `sub_agent`,
 * `worktree_setup`, `plain_text`, and `unknown`.
 * Always rendered on opaque reading surfaces (zero glass) with zero Vim mode.
 */
export function ToolDetailBody(props: ToolDetailBodyProps) {
  const store = AitStoreContext();
  const capHeight = computed(() => props.maxHeight ?? 320);
  const codeSize = () => store.settings().codeFontSize;

  function openFile(path: string, lineStart?: number, lineEnd?: number) {
    props.onOpenTarget?.(
      { kind: "file", path, lineStart, lineEnd },
      "center",
    );
  }

  function openExternal(url: string) {
    void openUrl(url).catch(() => {});
  }

  function openSubagent(subagentId: string) {
    if (props.agentId) {
      props.onOpenTarget?.(
        {
          kind: "provider_subagent",
          parentAgentId: props.agentId,
          subagentId,
        },
        "center",
      );
    } else {
      props.onOpenTarget?.({ kind: "agent", agentId: subagentId }, "center");
    }
  }

  return (
    <ReadingCanvas variant="canvas" class="gap-2 rounded-md">
      {(() => {
        const d = props.detail;
        switch (d.kind) {
          case "shell": {
            const failed = d.exitCode != null && d.exitCode !== 0;
            const fullText = d.output ? `$ ${d.command}\n${d.output}` : `$ ${d.command}`;
            return (
              <View class="gap-1.5">
                <If when={!props.hideHeader && d.cwd}>
                  {(cwd) => (
                    <Text
                      class="text-xs font-mono text-muted-foreground"
                      style={{ numberOfLines: 1 }}
                    >
                      {cwd()}
                    </Text>
                  )}
                </If>
                <CodeBlock
                  size="sm"
                  variant={failed ? "destructive" : "default"}
                  class={
                    isMobileLayout()
                      ? props.hideHeader
                        ? "border-0 bg-ait-card-header"
                        : undefined
                      : failed
                        ? "border-0"
                        : "border-0 bg-muted"
                  }
                  style={isMobileLayout() ? undefined : { borderWidth: 0 }}
                >
                  <CodeBlockHeader
                    class={
                      isMobileLayout()
                        ? props.hideHeader
                          ? "border-b-0 bg-transparent"
                          : undefined
                        : "border-b-0 bg-foreground/4 px-3"
                    }
                    style={isMobileLayout() ? undefined : { borderBottomWidth: 0 }}
                  >
                    <CodeBlockTitle>{`$ ${d.command}`}</CodeBlockTitle>
                    <CodeBlockActions>
                      <If when={d.exitCode != null}>
                        <Badge size="sm" tone={failed ? "destructive" : "neutral"}>
                          {`exit ${d.exitCode}`}
                        </Badge>
                      </If>
                      <CodeBlockCopyButton value={fullText} />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                  <If when={d.output && d.output.length > 0}>
                    <CodeBlockContent wrap style={{ maxHeight: capHeight() }}>
                      {d.output ?? ""}
                    </CodeBlockContent>
                  </If>
                </CodeBlock>
              </View>
            );
          }

          case "edit": {
            const hasPair = d.oldText != null || d.newText != null;
            return (
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <View
                    role="button"
                    onPress={() => openFile(d.path)}
                    class="flex-1 min-w-0 active:opacity-75"
                  >
                    <Text
                      class="text-xs font-mono text-primary"
                      style={{ numberOfLines: 1 }}
                    >
                      {d.path}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <If when={d.additions != null}>
                      <Text class="text-xs font-mono text-success">
                        {`+${d.additions}`}
                      </Text>
                    </If>
                    <If when={d.deletions != null}>
                      <Text class="text-xs font-mono text-destructive">
                        {`-${d.deletions}`}
                      </Text>
                    </If>
                  </View>
                </View>
                <ReadingCanvas variant="canvas" class="rounded-md overflow-hidden">
                  <DiffView
                    layout="unified"
                    language={inferLanguageFromPath(d.path)}
                    oldValue={hasPair ? (d.oldText ?? "") : undefined}
                    newValue={hasPair ? (d.newText ?? "") : undefined}
                    patch={!hasPair ? (d.patch ?? "") : undefined}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={codeSize()}
                    lineHeight={Math.round(codeSize() * 1.5)}
                    style={{ height: Math.min(capHeight(), 260) }}
                  />
                </ReadingCanvas>
              </View>
            );
          }

          case "write":
          case "read": {
            const rangeLabel =
              d.kind === "read" && d.lineStart != null
                ? d.lineEnd != null
                  ? `L${d.lineStart}–L${d.lineEnd}`
                  : `L${d.lineStart}`
                : null;
            const lineCount = Math.max(1, d.content.split("\n").length);
            const editorHeight = Math.min(capHeight(), Math.max(96, lineCount * 20 + 24));
            return (
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <View
                    role="button"
                    onPress={() =>
                      openFile(
                        d.path,
                        d.kind === "read" ? d.lineStart : undefined,
                        d.kind === "read" ? d.lineEnd : undefined,
                      )
                    }
                    class="flex-1 min-w-0 active:opacity-75"
                  >
                    <Text
                      class="text-xs font-mono text-primary"
                      style={{ numberOfLines: 1 }}
                    >
                      {d.path}
                    </Text>
                  </View>
                  <If when={rangeLabel}>
                    {(range) => (
                      <Text class="text-xs font-mono text-muted-foreground">
                        {range()}
                      </Text>
                    )}
                  </If>
                </View>
                <ReadingCanvas variant="canvas" class="rounded-md overflow-hidden">
                  <Editor
                    value={d.content}
                    language={inferLanguageFromPath(d.path, d.language)}
                    readOnly
                    lineNumbers
                    softWrap={false}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={codeSize()}
                    lineHeight={Math.round(codeSize() * 1.5)}
                    style={{ height: editorHeight }}
                  />
                </ReadingCanvas>
              </View>
            );
          }

          case "search": {
            return (
              <View class="gap-2">
                <View class="flex-row items-center gap-2">
                  <Badge size="sm" tone="neutral">
                    {d.mode}
                  </Badge>
                  <Text
                    class="flex-1 text-xs font-mono text-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {d.query}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {`${d.matches.length} matches`}
                  </Text>
                </View>
                <If
                  when={d.matches.length > 0}
                  else={
                    <Text class="text-xs text-muted-foreground">No matches found.</Text>
                  }
                >
                  <View class="gap-1">
                    <Each of={d.matches} key={(m, i) => `${m.path ?? m.url ?? "m"}-${m.line ?? i}`}>
                      {(match) => (
                        <View
                          role="button"
                          onPress={() => {
                            const m = match();
                            if (m.path) openFile(m.path, m.line);
                            else if (m.url) openExternal(m.url);
                          }}
                          class="rounded-md px-2.5 py-1.5 bg-muted/50 gap-0.5 active:opacity-80"
                        >
                          <View class="flex-row items-center justify-between gap-2">
                            <Text
                              class="flex-1 text-xs font-mono text-foreground"
                              style={{ numberOfLines: 1 }}
                            >
                              {match().title ?? match().path ?? match().url ?? "Result"}
                            </Text>
                            <If when={match().line != null}>
                              <Text class="text-xs font-mono text-muted-foreground">
                                {`:${match().line}`}
                              </Text>
                            </If>
                          </View>
                          <If when={match().snippet}>
                            {(snippet) => (
                              <Text
                                class="text-xs text-muted-foreground"
                                style={{ numberOfLines: 2 }}
                              >
                                {snippet()}
                              </Text>
                            )}
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            );
          }

          case "fetch": {
            const ok = d.statusCode == null || (d.statusCode >= 200 && d.statusCode < 400);
            return (
              <View class="gap-2">
                <View class="flex-row items-center justify-between gap-2">
                  <View
                    role="button"
                    onPress={() => openExternal(d.url)}
                    class="flex-1 min-w-0 active:opacity-75"
                  >
                    <Text
                      class="text-xs font-mono text-primary"
                      style={{ numberOfLines: 1 }}
                    >
                      {d.url}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <If when={d.statusCode != null}>
                      <Badge size="sm" tone={ok ? "neutral" : "destructive"}>
                        {String(d.statusCode)}
                      </Badge>
                    </If>
                    <If when={d.contentType}>
                      {(ct) => (
                        <Text
                          class="text-xs text-muted-foreground"
                          style={{ numberOfLines: 1 }}
                        >
                          {ct()}
                        </Text>
                      )}
                    </If>
                  </View>
                </View>
                <If when={d.excerpt}>
                  {(excerpt) => (
                    <CodeBlock size="sm">
                      <CodeBlockContent wrap style={{ maxHeight: capHeight() }}>
                        {excerpt()}
                      </CodeBlockContent>
                    </CodeBlock>
                  )}
                </If>
              </View>
            );
          }

          case "sub_agent": {
            return (
              <View class="gap-2">
                <View class="flex-row items-center justify-between gap-2">
                  <Text
                    class="flex-1 text-xs font-medium text-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {d.title}
                  </Text>
                  <If when={d.subagentId}>
                    {(subId) => (
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => openSubagent(subId())}
                      >
                        Open sub-agent
                      </Button>
                    )}
                  </If>
                </View>
                <If
                  when={d.activities.length > 0}
                  else={
                    <Text class="text-xs text-muted-foreground">
                      Waiting for sub-agent activity...
                    </Text>
                  }
                >
                  <View class="gap-1">
                    <Each of={d.activities} key={(a, i) => `${a.tool}-${i}`}>
                      {(act) => (
                        <View class="flex-row items-center gap-2 py-0.5">
                          <If
                            when={act().status === "running"}
                            else={
                              <View
                                class={`h-1.5 w-1.5 rounded-full ${statusDotClass(act().status)}`}
                              />
                            }
                          >
                            <Spinner diameter={10} tint={token("muted-foreground")} />
                          </If>
                          <Text class="text-xs font-mono text-muted-foreground">
                            {`[${act().tool}]`}
                          </Text>
                          <Text
                            class="flex-1 text-xs text-foreground"
                            style={{ numberOfLines: 1 }}
                          >
                            {act().summary}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            );
          }

          case "worktree_setup": {
            return (
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text
                    class="text-xs font-medium text-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {d.step}
                  </Text>
                  <If when={d.branch}>
                    {(branch) => (
                      <Text class="text-xs font-mono text-muted-foreground">
                        {branch()}
                      </Text>
                    )}
                  </If>
                </View>
                <If when={d.output}>
                  {(output) => (
                    <CodeBlock size="sm">
                      <CodeBlockContent style={{ maxHeight: capHeight() }}>
                        {output()}
                      </CodeBlockContent>
                    </CodeBlock>
                  )}
                </If>
              </View>
            );
          }

          case "plain_text": {
            return (
              <View class="gap-1.5">
                <If when={d.label}>
                  {(label) => (
                    <Text class="text-xs font-medium text-muted-foreground">
                      {label()}
                    </Text>
                  )}
                </If>
                <CodeBlock size="sm">
                  <CodeBlockContent wrap style={{ maxHeight: capHeight() }}>
                    {d.text}
                  </CodeBlockContent>
                </CodeBlock>
              </View>
            );
          }

          case "unknown": {
            const shellCommand = extractPureShellCommand(d.fields);
            if (shellCommand != null) {
              return (
                <CodeBlock
                  size="sm"
                  class={isMobileLayout() && props.hideHeader ? "border-0 bg-ait-card-header" : undefined}
                >
                  <CodeBlockContent wrap language="bash" style={{ maxHeight: capHeight() }}>
                    {`$ ${shellCommand}`}
                  </CodeBlockContent>
                </CodeBlock>
              );
            }
            const rows = collectUnknownRows(d.fields);
            return (
              <View class="gap-2">
                <If when={!props.hideHeader && d.rawName}>
                  <Text class="text-xs font-mono text-muted-foreground">
                    {d.rawName}
                  </Text>
                </If>
                <If when={rows.length > 0}>
                  <View class="gap-2 rounded-md bg-muted/50 px-3 py-2.5">
                    <Each of={rows} key={(row) => row.key}>
                      {(row) => (
                        <View class="gap-0.5">
                          <Text class="text-xs text-muted-foreground">
                            {row().label}
                          </Text>
                          <Text
                            class="text-xs font-mono text-foreground"
                            style={{ userSelect: "text" }}
                          >
                            {row().value}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
                <If when={d.images && d.images.length > 0}>
                  <Scroll horizontal scrollbar={false} contentStyle={{ gap: 8 }}>
                    <Each of={d.images ?? []} key={(src) => src}>
                      {(src) => (
                        <Image
                          src={src()}
                          style={{ width: 120, height: 84, borderRadius: 6 }}
                        />
                      )}
                    </Each>
                  </Scroll>
                </If>
              </View>
            );
          }
        }
      })()}
    </ReadingCanvas>
  );
}

export interface ToolDetailSheetProps extends ToolDetailHandlers {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly subtitle?: string;
  readonly detail: ToolCallDetail | null;
}

/**
 * Compact/mobile detail sheet for inspecting a tool call without crowding the stream timeline.
 */
export function ToolDetailSheet(props: ToolDetailSheetProps) {
  return (
    <Sheet open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <SheetContent side="bottom" detents={["medium", "large"]}>
        <SheetHeader>
          <SheetTitle>{props.title}</SheetTitle>
          <If when={props.subtitle}>
            {(sub) => <SheetDescription>{sub()}</SheetDescription>}
          </If>
        </SheetHeader>
        <If when={props.detail}>
          {(detail) => (
            <ToolDetailBody
              detail={detail()}
              agentId={props.agentId}
              onOpenTarget={props.onOpenTarget}
              maxHeight={460}
            />
          )}
        </If>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Creates a reusable compact-sheet controller for a list of tool calls.
 */
export function createToolSheetState() {
  const activeSig = signal<{
    readonly title: string;
    readonly subtitle?: string;
    readonly detail: ToolCallDetail;
  } | null>(null);

  return {
    active: () => activeSig(),
    open(title: string, detail: ToolCallDetail, subtitle?: string) {
      activeSig.set({ title, detail, subtitle });
    },
    close() {
      activeSig.set(null);
    },
  };
}

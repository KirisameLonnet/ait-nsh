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
  FileTypeIcon,
  ReadingCanvas,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Spinner,
} from "@/ui";

import { CollapsibleOverflowBox } from "./tools/ToolCardPrimitives";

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
  /** Render inside an enclosing ToolCardShell without painting a second outer card layer. */
  readonly embedded?: boolean;
  /** True when the enclosing row truncated the file path, so the embedded card reveals the full path. */
  readonly pathTruncated?: boolean;
}

function stripTrailingNewlines(text: string): string {
  return text.replace(/(?:\r?\n)+$/, "");
}

function countLines(text: string): number {
  const cleaned = stripTrailingNewlines(text);
  if (!cleaned) return 0;
  return cleaned.split("\n").length;
}

function estimateEditRowCount(d: Extract<ToolCallDetail, { kind: "edit" }>): number {
  const hasPair = d.oldText != null || d.newText != null;
  if (hasPair) {
    const oldLines = countLines(d.oldText ?? "");
    const newLines = countLines(d.newText ?? "");
    if (d.additions != null && d.deletions != null) {
      return Math.max(1, oldLines + d.additions);
    }
    if (d.oldText === d.newText) {
      return Math.max(1, oldLines);
    }
    return Math.max(1, oldLines + newLines);
  }
  const patchLines = stripTrailingNewlines(d.patch ?? "")
    .split("\n")
    .filter((line) => !line.startsWith("--- ") && !line.startsWith("+++ "));
  return Math.max(1, patchLines.length);
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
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

  const renderDetail = () => {
        const d = props.detail;
        switch (d.kind) {
          case "shell": {
            const failed = d.exitCode != null && d.exitCode !== 0;
            const outputText = (d.output ?? "").replace(/^\n+|\n+$/g, "");
            const hasOutput = outputText.length > 0;
            return (
              <View class="gap-3" style={{ minWidth: 0 }}>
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
                {/* Command block: separate and copyable; exit code shown only when non-zero. */}
                <CodeBlock
                  size="sm"
                  variant={failed ? "destructive" : "default"}
                  class={
                    props.embedded
                      ? "border-0 bg-background/60"
                      : isMobileLayout()
                        ? props.hideHeader
                          ? "border-0 bg-ait-card-header"
                          : undefined
                        : failed
                          ? "border-0"
                          : "border-0 bg-muted"
                  }
                  style={isMobileLayout() && !props.embedded ? undefined : { borderWidth: 0 }}
                >
                  <CodeBlockHeader
                    class="border-b-0 bg-transparent px-3"
                    style={{ borderBottomWidth: 0 }}
                  >
                    <CodeBlockTitle>{`$ ${d.command}`}</CodeBlockTitle>
                    <CodeBlockActions>
                      <If when={failed}>
                        <Badge size="sm" tone="destructive">
                          {`exit ${d.exitCode}`}
                        </Badge>
                      </If>
                      <CodeBlockCopyButton value={d.command} />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                </CodeBlock>
                {/* Output block: separate below the command, capped with fade + Show more when embedded. */}
                <If when={hasOutput}>
                  <View class="gap-1" style={{ minWidth: 0 }}>
                    <Text
                      class="text-xs font-semibold text-foreground/85"
                      style={{ fontSize: 12, lineHeight: 16 }}
                    >
                      Output
                    </Text>
                    <If
                      when={props.embedded}
                      else={
                        <CodeBlock
                          size="sm"
                          class={isMobileLayout() ? undefined : "border-0 bg-muted"}
                          style={isMobileLayout() ? undefined : { borderWidth: 0 }}
                        >
                          <CodeBlockContent wrap style={{ maxHeight: capHeight() }}>
                            {outputText}
                          </CodeBlockContent>
                        </CodeBlock>
                      }
                    >
                      <CollapsibleOverflowBox
                        maxHeight={Math.min(capHeight(), 220)}
                        estimateOverflow={outputText.length > 420 || outputText.split("\n").length > 9}
                      >
                        <Text
                          class="font-mono text-xs text-foreground/90"
                          style={{ fontSize: 12, lineHeight: 18, userSelect: "text" }}
                        >
                          {outputText}
                        </Text>
                      </CollapsibleOverflowBox>
                    </If>
                  </View>
                </If>
              </View>
            );
          }

          case "edit": {
            const hasPair = d.oldText != null || d.newText != null;
            const rowHeight = Math.round(codeSize() * 1.5);
            const editRows = estimateEditRowCount(d);
            const editHeight = Math.min(capHeight(), editRows * rowHeight);
            const showPath = !props.embedded || props.pathTruncated === true;
            const hasStats = d.additions != null || d.deletions != null;
            const showHeader = showPath || hasStats;
            return (
              <View class="gap-2" style={{ minWidth: 0 }}>
                <If when={showHeader}>
                  <View
                    class={
                      showPath
                        ? "flex-row items-center justify-between gap-2"
                        : "flex-row items-center gap-2"
                    }
                    style={{ minWidth: 0 }}
                  >
                    <If when={showPath}>
                      <View
                        role="button"
                        onPress={() => openFile(d.path)}
                        class="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-75"
                        style={{ cursor: "pointer" }}
                      >
                        <FileTypeIcon name={fileNameOf(d.path)} size={14} />
                        <Text
                          class="min-w-0 flex-1 text-xs font-mono text-primary"
                          style={props.embedded ? undefined : { numberOfLines: 1 }}
                        >
                          {d.path}
                        </Text>
                      </View>
                    </If>
                    <If when={hasStats}>
                      <View class="shrink-0 flex-row items-center gap-2">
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
                    </If>
                  </View>
                </If>
                <ReadingCanvas variant="canvas" class="overflow-hidden rounded-lg">
                  <DiffView
                    layout="unified"
                    language={inferLanguageFromPath(d.path)}
                    oldValue={hasPair ? stripTrailingNewlines(d.oldText ?? "") : undefined}
                    newValue={hasPair ? stripTrailingNewlines(d.newText ?? "") : undefined}
                    patch={!hasPair ? stripTrailingNewlines(d.patch ?? "") : undefined}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={codeSize()}
                    lineHeight={rowHeight}
                    style={{ height: editHeight }}
                  />
                </ReadingCanvas>
              </View>
            );
          }

          case "write": {
            const cleanContent = stripTrailingNewlines(d.content);
            const lineCount = Math.max(1, countLines(cleanContent));
            const rowHeight = Math.round(codeSize() * 1.5);
            const diffHeight = Math.min(capHeight(), lineCount * rowHeight);
            const showPath = !props.embedded || props.pathTruncated === true;
            return (
              <View class="gap-2" style={{ minWidth: 0 }}>
                <View
                  class={
                    showPath
                      ? "flex-row items-center justify-between gap-2"
                      : "flex-row items-center gap-2"
                  }
                  style={{ minWidth: 0 }}
                >
                  <If when={showPath}>
                    <View
                      role="button"
                      onPress={() => openFile(d.path)}
                      class="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-75"
                      style={{ cursor: "pointer" }}
                    >
                      <FileTypeIcon name={fileNameOf(d.path)} size={14} />
                      <Text
                        class="min-w-0 flex-1 text-xs font-mono text-primary"
                        style={props.embedded ? undefined : { numberOfLines: 1 }}
                      >
                        {d.path}
                      </Text>
                    </View>
                  </If>
                  <Text class="shrink-0 text-xs font-mono text-success">
                    {`+${lineCount}`}
                  </Text>
                </View>
                <ReadingCanvas variant="canvas" class="overflow-hidden rounded-lg">
                  <DiffView
                    layout="unified"
                    language={inferLanguageFromPath(d.path, d.language)}
                    oldValue=""
                    newValue={cleanContent}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={codeSize()}
                    lineHeight={rowHeight}
                    style={{ height: diffHeight }}
                  />
                </ReadingCanvas>
              </View>
            );
          }

          case "read": {
            const rangeLabel =
              d.lineStart != null
                ? d.lineEnd != null
                  ? `L${d.lineStart}–L${d.lineEnd}`
                  : `L${d.lineStart}`
                : null;
            const cleanContent = stripTrailingNewlines(d.content);
            const rowHeight = Math.round(codeSize() * 1.5);
            const maxRows = Math.max(1, Math.floor(capHeight() / rowHeight));
            const firstLine = d.lineStart != null && d.lineStart >= 1 ? d.lineStart : 1;
            const showPath = !props.embedded || props.pathTruncated === true;
            const showHeader = showPath || rangeLabel != null;
            return (
              <View class="gap-2" style={{ minWidth: 0 }}>
                <If when={showHeader}>
                  <View
                    class={
                      showPath
                        ? "flex-row items-center justify-between gap-2"
                        : "flex-row items-center gap-2"
                    }
                    style={{ minWidth: 0 }}
                  >
                    <If when={showPath}>
                      <View
                        role="button"
                        onPress={() => openFile(d.path, d.lineStart, d.lineEnd)}
                        class="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-75"
                        style={{ cursor: "pointer" }}
                      >
                        <FileTypeIcon name={fileNameOf(d.path)} size={14} />
                        <Text
                          class="min-w-0 flex-1 text-xs font-mono text-primary"
                          style={props.embedded ? undefined : { numberOfLines: 1 }}
                        >
                          {d.path}
                        </Text>
                      </View>
                    </If>
                    <If when={rangeLabel}>
                      {(range) => (
                        <Text class="shrink-0 text-xs font-mono text-muted-foreground">
                          {range()}
                        </Text>
                      )}
                    </If>
                  </View>
                </If>
                <ReadingCanvas variant="canvas" class="overflow-hidden rounded-lg py-1">
                  <Editor
                    value={cleanContent}
                    language={inferLanguageFromPath(d.path, d.language)}
                    readOnly
                    lineNumbers={(line) => String(firstLine + line)}
                    softWrap={false}
                    folding={false}
                    activeLine={false}
                    indentGuides={false}
                    scrollBeyondLastLine={false}
                    minRows={1}
                    maxRows={maxRows}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={codeSize()}
                    lineHeight={rowHeight}
                    style={{
                      backgroundColor: "transparent",
                      borderWidth: 0,
                      borderRadius: 0,
                      boxShadow: "none",
                      outlineWidth: 0,
                    }}
                    styles={{
                      gutter: { backgroundColor: "transparent" },
                      content: {
                        backgroundColor: "transparent",
                        borderWidth: 0,
                        boxShadow: "none",
                      },
                      activeLine: { backgroundColor: "transparent" },
                    }}
                    classes={{
                      activeLineNumber: "text-muted-foreground",
                    }}
                  />
                </ReadingCanvas>
              </View>
            );
          }

          case "search": {
            return (
              <View class="gap-2" style={{ minWidth: 0 }}>
                <View class="flex-row items-center gap-2" style={{ minWidth: 0 }}>
                  <Badge size="sm" tone="neutral">
                    {d.mode}
                  </Badge>
                  <Text
                    class="min-w-0 flex-1 text-xs font-mono text-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {d.query}
                  </Text>
                  <Text class="shrink-0 text-xs text-muted-foreground">
                    {`${d.matches.length} ${d.matches.length === 1 ? "match" : "matches"}`}
                  </Text>
                </View>
                <If
                  when={d.matches.length > 0}
                  else={
                    <Text class="text-xs text-muted-foreground">No matches found.</Text>
                  }
                >
                  <CollapsibleOverflowBox
                    maxHeight={Math.min(capHeight(), 220)}
                    estimateOverflow={d.matches.length > 7}
                  >
                    <View class="gap-1" style={{ minWidth: 0 }}>
                      <Each of={d.matches} key={(m, i) => `${m.path ?? m.url ?? "m"}-${m.line ?? i}`}>
                        {(match) => (
                          <View
                            role="button"
                            onPress={() => {
                              const m = match();
                              if (m.path) openFile(m.path, m.line);
                              else if (m.url) openExternal(m.url);
                            }}
                            class="gap-0.5 rounded-md px-2 py-1.5 hover:bg-foreground/5 active:opacity-80"
                            style={{ cursor: "pointer" }}
                          >
                            <View class="flex-row items-center justify-between gap-2" style={{ minWidth: 0 }}>
                              <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                                <If when={Boolean(match().path)}>
                                  <FileTypeIcon name={fileNameOf(match().path!)} size={13} />
                                </If>
                                <Text
                                  class="min-w-0 flex-1 text-xs font-mono text-foreground"
                                  style={{ numberOfLines: 1 }}
                                >
                                  {match().title ?? match().path ?? match().url ?? "Result"}
                                </Text>
                              </View>
                              <If when={match().line != null}>
                                <Text class="shrink-0 text-xs font-mono text-muted-foreground">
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
                  </CollapsibleOverflowBox>
                </If>
              </View>
            );
          }

          case "fetch": {
            const ok = d.statusCode == null || (d.statusCode >= 200 && d.statusCode < 400);
            return (
              <View class="gap-2" style={{ minWidth: 0 }}>
                <View class="flex-row items-center justify-between gap-2" style={{ minWidth: 0 }}>
                  <View
                    role="button"
                    onPress={() => openExternal(d.url)}
                    class="min-w-0 flex-1 active:opacity-75"
                    style={{ cursor: "pointer" }}
                  >
                    <Text
                      class="text-xs font-mono text-primary"
                      style={{ numberOfLines: 1 }}
                    >
                      {d.url}
                    </Text>
                  </View>
                  <View class="shrink-0 flex-row items-center gap-1.5">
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
                    <If
                      when={props.embedded}
                      else={
                        <CodeBlock size="sm">
                          <CodeBlockContent wrap style={{ maxHeight: capHeight() }}>
                            {excerpt()}
                          </CodeBlockContent>
                        </CodeBlock>
                      }
                    >
                      <CollapsibleOverflowBox
                        maxHeight={Math.min(capHeight(), 200)}
                        estimateOverflow={excerpt().length > 380 || excerpt().split("\n").length > 8}
                      >
                        <Text
                          class="text-xs text-foreground/90"
                          style={{ fontSize: 12, lineHeight: 18, userSelect: "text" }}
                        >
                          {excerpt()}
                        </Text>
                      </CollapsibleOverflowBox>
                    </If>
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
  };

  return (
    <If
      when={Boolean(props.embedded)}
      else={
        <ReadingCanvas variant="canvas" class="gap-2 rounded-md">
          {renderDetail()}
        </ReadingCanvas>
      }
    >
      <View class="gap-2" style={{ minWidth: 0 }}>
        {renderDetail()}
      </View>
    </If>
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

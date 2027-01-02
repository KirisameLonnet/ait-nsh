import type { Bounds, JSX } from "nsh";
import { cleanup, Clipboard, computed, Image, openUrl, Scroll, signal, Text, token, untracked, View } from "nsh";
import type {
  TextViewCodeBlock,
  TextViewLinkPressEvent,
  TextViewRange,
  TextViewRef,
  TextViewStyles,
} from "nsh/base";

import {
  AitStoreContext,
  compensateUiFontScale,
  DaemonClientContext,
  formatOriginLabel,
  isSystemInputOrigin,
  parseAitInputEnvelope,
  summarizeSystemNotice,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  userMessageTargetFontSize,
  type ComposerAttachment,
  type PanelHostZone,
  type RewindScope,
  type StreamItem,
  type WorkspaceTabTarget,
} from "@/contracts";
import { effectiveMonoFontFamily, isMobileLayout, SUPPORTS_MASK_IMAGE, transparentOf } from "@/theme";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  Badge,
  Button,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Editor,
  IconAction,
  iconActionGap,
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  ReadingCanvas,
  Spinner,
  TextView,
  toast,
  CopyIcon,
  CheckIcon,
  FileTextIcon,
  LayersIcon,
  ListChevronsDownUpIcon,
  MessageSquareIcon,
  Undo2Icon,
} from "@/ui";

import { StreamingTextReveal } from "./stream-enter-motion";

import {
  formatDurationMs,
  ThinkingGroup,
  ToolCallGroup,
  WorkGroup,
} from "./ThinkingTrace";
import { TraceQuietRow } from "./tools";
import {
  groupStreamItemsToRows,
  type TimelineRow,
  type TurnActivityState,
  type WorkDetailExpansionStore,
  type WorkDetailLevel,
} from "./work-details";
import { formatClockTime, TurnChangesCard, TurnFooter } from "./TurnChangesFooter";
import { MermaidDiagram } from "./MermaidDiagram";
import { QuotaFailureNotice } from "./QuotaResumeCard";
import { AssistantReplyImage } from "./AssistantImage";
import { UserMessageImages, type UserImageAttachment } from "./UserMessageImages";
import { SelectionActionBar } from "./SelectionActionBar";
import { buildQuoteAttachment, fenceCode, fitsInQuote } from "./selection-quote";
import { StreamSelectionContext } from "./stream-selection";

// ============================================================================
// Timeline Grouping & Search Helpers
// ============================================================================

export { groupStreamItemsToRows, type TimelineRow };

/** Finds all case-insensitive UTF-16 ranges of `query` inside `text`. */
export function findSearchRanges(text: string, query: string): TextViewRange[] {
  const q = query.trim().toLowerCase();
  if (!q || !text) return [];
  const hay = text.toLowerCase();
  const ranges: TextViewRange[] = [];
  let start = 0;
  while (start < hay.length) {
    const idx = hay.indexOf(q, start);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + q.length });
    start = idx + q.length;
  }
  return ranges;
}

/** Parses file path links (`src/a.ts:12`, `./b.tsx#L10-L20`, `file:///abs/c.rs`). */
function parseFileLinkTarget(
  rawUrl: string,
): { readonly path: string; readonly lineStart?: number; readonly lineEnd?: number } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return null;

  let pathPart = trimmed.startsWith("file://") ? trimmed.slice("file://".length) : trimmed;
  let lineStart: number | undefined;
  let lineEnd: number | undefined;

  const hashMatch = /#L(\d+)(?:-L?(\d+))?$/i.exec(pathPart);
  if (hashMatch) {
    lineStart = Number.parseInt(hashMatch[1]!, 10);
    if (hashMatch[2]) lineEnd = Number.parseInt(hashMatch[2], 10);
    pathPart = pathPart.slice(0, hashMatch.index);
  } else {
    const colonMatch = /:(\d+)(?:-(\d+))?$/.exec(pathPart);
    if (colonMatch) {
      lineStart = Number.parseInt(colonMatch[1]!, 10);
      if (colonMatch[2]) lineEnd = Number.parseInt(colonMatch[2], 10);
      pathPart = pathPart.slice(0, colonMatch.index);
    }
  }

  if (!pathPart) return null;
  // Require path-like structure (contains `/` or file extension) so arbitrary non-file tokens aren't hijacked.
  if (!pathPart.includes("/") && !/\.[a-zA-Z0-9]{1,8}$/.test(pathPart)) return null;
  return { path: pathPart, lineStart, lineEnd };
}

function rewindScopeLabel(scope: RewindScope): string {
  switch (scope) {
    case "conversation":
      return "Rewind conversation";
    case "files":
      return "Rewind files";
    case "both":
      return "Rewind conversation and files";
  }
}

function rewindScopeIcon(scope: RewindScope) {
  switch (scope) {
    case "conversation":
      return MessageSquareIcon;
    case "files":
      return FileTextIcon;
    case "both":
      return LayersIcon;
  }
}

// ============================================================================
// Code Block (1.5s Copy Feedback) & Mermaid Slot
// ============================================================================

function CopyButton1500ms(props: { readonly value: string }) {
  const copiedSig = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    if (timer != null) clearTimeout(timer);
  });

  return (
    <Button
      size="sm"
      variant="ghost"
      accessibilityLabel={copiedSig() ? "Copied" : "Copy code"}
      onPress={() => {
        void Clipboard.writeText(props.value).finally(() => {
          copiedSig.set(true);
          if (timer != null) clearTimeout(timer);
          timer = setTimeout(() => {
            copiedSig.set(false);
          }, 1500);
        });
      }}
    >
      {copiedSig() ? "Copied" : "Copy code"}
    </Button>
  );
}

function MermaidCodeBlock(props: {
  readonly code: string;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
  readonly streaming?: boolean;
}) {
  const showSourceSig = signal(false);
  const fullscreenSig = signal(false);
  const diagram = (expanded: boolean) =>
    props.renderMermaidSvg ? (
      props.renderMermaidSvg(props.code)
    ) : (
      <MermaidDiagram code={props.code} streaming={props.streaming} expanded={expanded} />
    );

  return (
    <View class="my-2">
      <CodeBlock
        size="sm"
        class={isMobileLayout() ? "border-0 bg-ait-card-header" : "border-0 bg-muted"}
        style={isMobileLayout() ? undefined : { borderWidth: 0 }}
      >
        <CodeBlockHeader
          class={isMobileLayout() ? "bg-transparent" : "border-b-0 bg-foreground/4 px-3"}
          style={isMobileLayout() ? { userSelect: "none" } : { borderBottomWidth: 0, userSelect: "none" }}
        >
          <CodeBlockTitle>mermaid</CodeBlockTitle>
          <CodeBlockActions>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => showSourceSig.update((v) => !v)}
            >
              {showSourceSig() ? "Diagram" : "Source"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => fullscreenSig.set(true)}
            >
              Expand
            </Button>
            <CopyButton1500ms value={props.code} />
          </CodeBlockActions>
        </CodeBlockHeader>
        <If
          when={!showSourceSig()}
          else={
            <CodeBlockContent language="mermaid">
              {props.code}
            </CodeBlockContent>
          }
        >
          <ReadingCanvas variant="canvas" class="p-3">
            {diagram(false)}
          </ReadingCanvas>
        </If>
      </CodeBlock>

      <Dialog open={fullscreenSig()} onOpenChange={(open) => fullscreenSig.set(open)}>
        <DialogContent width={760}>
          <DialogHeader>
            <DialogTitle>Mermaid Diagram</DialogTitle>
          </DialogHeader>
          <Scroll style={{ maxHeight: 520 }}>
            <ReadingCanvas variant="canvas" class="p-4">
              {diagram(true)}
            </ReadingCanvas>
          </Scroll>
        </DialogContent>
      </Dialog>
    </View>
  );
}

function StreamCodeBlock(props: {
  readonly block: TextViewCodeBlock;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
  readonly streaming?: boolean;
  readonly onQuoteCode?: (code: string, language?: string | null) => void;
}) {
  const store = AitStoreContext();
  const isMermaid = computed(
    () => (props.block.language ?? "").trim().toLowerCase() === "mermaid",
  );
  const customCodeSize = computed(
    () => store.settings().codeFontSize !== DEFAULT_CODE_FONT_SIZE,
  );
  const codeLineHeight = computed(() => Math.round(store.settings().codeFontSize * 1.5));
  const codeLineCount = computed(() =>
    Math.max(1, props.block.code.replace(/\n$/, "").split("\n").length),
  );

  return (
    <If
      when={isMermaid()}
      else={
        <View class="my-2">
          <CodeBlock
            size="sm"
            class={isMobileLayout() ? "border-0 bg-ait-card-header" : "border-0 bg-muted"}
            style={isMobileLayout() ? undefined : { borderWidth: 0 }}
          >
            <CodeBlockHeader
              class={isMobileLayout() ? "bg-transparent px-3" : "border-b-0 bg-foreground/4 px-3"}
              style={isMobileLayout() ? { userSelect: "none" } : { borderBottomWidth: 0, userSelect: "none" }}
            >
              <CodeBlockTitle>{props.block.language || "code"}</CodeBlockTitle>
              <CodeBlockActions>
                <If when={props.onQuoteCode != null}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!fitsInQuote(props.block.code)}
                    accessibilityLabel="Quote code"
                    onPress={() => props.onQuoteCode?.(props.block.code, props.block.language)}
                  >
                    Quote
                  </Button>
                </If>
                <CopyButton1500ms value={props.block.code} />
              </CodeBlockActions>
            </CodeBlockHeader>
            <View
              class="relative"
              style={
                isMobileLayout() && !props.block.wrap && SUPPORTS_MASK_IMAGE
                  ? { maskImage: "linear-gradient(to right, black 0%, black 90%, transparent 100%)" }
                  : undefined
              }
            >
              <If
                when={customCodeSize() && Boolean(props.block.language)}
                else={
                  <CodeBlockContent
                    language={props.block.language || undefined}
                    wrap={props.block.wrap}
                    fadingEdgeLength={isMobileLayout() ? { start: 12, end: 24 } : 0}
                    style={isMobileLayout() ? { marginRight: 10 } : undefined}
                  >
                    {props.block.code}
                  </CodeBlockContent>
                }
              >
                <View class="px-2.5 py-2">
                  <Editor
                    value={props.block.code.replace(/\n$/, "")}
                    language={props.block.language || undefined}
                    readOnly
                    highlighting
                    lineNumbers={false}
                    softWrap={props.block.wrap}
                    minRows={1}
                    activeLine={false}
                    indentGuides={false}
                    scrollBeyondLastLine={false}
                    folding={false}
                    fontFamily={effectiveMonoFontFamily()}
                    fontSize={store.settings().codeFontSize}
                    lineHeight={codeLineHeight()}
                    accessibilityLabel={props.block.language || "Code block"}
                    style={{
                      height: codeLineCount() * codeLineHeight() + 4,
                      backgroundColor: "transparent",
                      borderWidth: 0,
                      borderRadius: 0,
                      boxShadow: "none",
                      outlineWidth: 0,
                    }}
                  />
                </View>
              </If>
              <If when={isMobileLayout() && !props.block.wrap && !SUPPORTS_MASK_IMAGE}>
                <View
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    right: 0,
                    width: 38,
                    pointerEvents: "none",
                    backgroundImage: `linear-gradient(to left, ${String(token("ait-card-header"))} 0px, ${String(token("ait-card-header"))} 10px, ${transparentOf(String(token("ait-card-header")))} 38px)`,
                  }}
                />
              </If>
            </View>
          </CodeBlock>
        </View>
      }
    >
      <MermaidCodeBlock
        code={props.block.code}
        renderMermaidSvg={props.renderMermaidSvg}
        streaming={props.streaming}
      />
    </If>
  );
}

// ============================================================================
// Attachment Chips for User Messages
// ============================================================================

function UserAttachmentStrip(props: {
  readonly attachments: readonly ComposerAttachment[];
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}) {
  function attachmentTitle(att: ComposerAttachment): string {
    switch (att.kind) {
      case "image":
      case "file":
        return att.name;
      case "forge_item":
        return `${att.item.kind === "change_request" ? "PR" : "Issue"} #${att.item.number}`;
      case "quote":
        return att.sourceLabel;
      case "review":
        return `${att.comments.length} review comments`;
      case "browser_element":
        return `<${att.annotation.tagName}> ${att.annotation.selector}`;
    }
  }

  function attachmentDescription(att: ComposerAttachment): string {
    switch (att.kind) {
      case "image":
        return att.mimeType ?? "Image";
      case "file":
        return att.lineStart != null
          ? `${att.path}:${att.lineStart}${att.lineEnd ? `-${att.lineEnd}` : ""}`
          : att.path;
      case "forge_item":
        return att.item.title;
      case "quote":
        return att.text;
      case "review":
        return att.comments[0]?.path ?? "Diff review";
      case "browser_element":
        return att.annotation.note ?? att.annotation.textExcerpt ?? "Browser element";
    }
  }

  return (
    <If when={props.attachments.length > 0}>
      <AttachmentGroup>
        <Each of={props.attachments} key={(a) => a.id}>
          {(att) => (
            <View
              role="button"
              onPress={() => {
                const a = att();
                if (a.kind === "file") {
                  props.onOpenTarget?.(
                    {
                      kind: "file",
                      path: a.path,
                      lineStart: a.lineStart,
                      lineEnd: a.lineEnd,
                    },
                    "center",
                  );
                } else if (a.kind === "forge_item") {
                  void openUrl(a.item.url).catch(() => {});
                }
              }}
            >
              <Attachment size="sm">
                <If when={att().kind === "image"}>
                  <AttachmentMedia>
                    <Image
                      src={(att() as Extract<ComposerAttachment, { kind: "image" }>).uri}
                      style={{ width: 32, height: 32, borderRadius: 4 }}
                    />
                  </AttachmentMedia>
                </If>
                <AttachmentContent>
                  <AttachmentTitle>{attachmentTitle(att())}</AttachmentTitle>
                  <AttachmentDescription>
                    {attachmentDescription(att())}
                  </AttachmentDescription>
                </AttachmentContent>
              </Attachment>
            </View>
          )}
        </Each>
      </AttachmentGroup>
    </If>
  );
}

// ============================================================================
// Stream Item Renderers (All 9 StreamItem Kinds)
// ============================================================================

export interface MessageTurnRowProps {
  readonly agentId: string;
  readonly row: TimelineRow;
  readonly turnState?: TurnActivityState;
  readonly detailLevel?: WorkDetailLevel;
  readonly expansionStore?: WorkDetailExpansionStore;
  readonly searchQuery?: string;
  readonly activeSearchMatchIndex?: number | null;
  readonly waitingApproval?: boolean;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly onRestoreDraft?: (text: string) => void;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
}

function UserMessageView(props: {
  readonly agentId: string;
  readonly item: Extract<StreamItem, { kind: "user_message" }>;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly onRestoreDraft?: (text: string) => void;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const copiedSig = signal(false);
  const rewindingSig = signal(false);
  const noticeExpandedSig = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    if (timer != null) clearTimeout(timer);
  });

  const agentInfo = computed(() => store.agentById(props.agentId));
  const serverId = computed(() => {
    const fromAgent = agentInfo()?.serverId;
    if (fromAgent) return fromAgent;
    const slash = props.agentId.indexOf("/");
    return slash > 0 ? props.agentId.slice(0, slash) : undefined;
  });
  const workspaceRoot = computed(() => {
    const ag = agentInfo();
    if (!ag?.workspaceId) return undefined;
    return store.workspaces().find((w) => w.id === ag.workspaceId)?.path;
  });

  const rewindScopes = computed(() => props.item.rewindScopes ?? []);
  const imageAttachments = computed<readonly UserImageAttachment[]>(() =>
    (props.item.attachments ?? []).filter(
      (att): att is UserImageAttachment => att.kind === "image",
    ),
  );
  const otherAttachments = computed(() =>
    (props.item.attachments ?? []).filter((att) => att.kind !== "image"),
  );
  const imageSources = computed(() => props.item.imageSources ?? []);
  const hasImages = computed(() => imageAttachments().length > 0 || imageSources().length > 0);
  const envelope = computed(() => parseAitInputEnvelope(props.item.text));
  const displayText = computed(() => envelope()?.text ?? props.item.text);
  const systemOrigin = computed(() => {
    const env = envelope();
    if (env) return env.origin.kind;
    if (isSystemInputOrigin(props.item.originKind)) return props.item.originKind;
    if (isSystemInputOrigin(props.item.sourceLabel)) return props.item.sourceLabel;
    return undefined;
  });
  const isSystemNotice = computed(() => systemOrigin() !== undefined);
  const systemLabel = computed(
    () =>
      envelope()?.label ??
      formatOriginLabel(props.item.originKind) ??
      formatOriginLabel(props.item.sourceLabel) ??
      "System notice · Ait",
  );
  const systemSummary = computed(() => {
    const env = envelope();
    if (env) return { summary: env.summary, hasDetails: env.hasDetails };
    return summarizeSystemNotice(displayText(), systemLabel());
  });
  const hasText = computed(() => displayText().trim().length > 0);
  const voiceTranscriptEntries = computed(() => props.item.voiceTranscript ?? []);
  const hasTranscript = computed(
    () => Boolean(props.item.transcript) || voiceTranscriptEntries().length > 0,
  );
  const authorLabel = computed(() => {
    const author = props.item.author;
    if (!author) return undefined;
    if (author.kind === "guest") return author.displayName || undefined;
    if (author.kind === "agent") return `Agent ${author.shortId}`;
    return undefined;
  });
  const headerLabel = computed(
    () => formatOriginLabel(props.item.sourceLabel) || authorLabel(),
  );
  const hasTextBubble = computed(
    () =>
      hasText() ||
      otherAttachments().length > 0 ||
      hasTranscript() ||
      Boolean(headerLabel()),
  );

  function handleCopy() {
    void Clipboard.writeText(displayText()).finally(() => {
      copiedSig.set(true);
      if (timer != null) clearTimeout(timer);
      timer = setTimeout(() => copiedSig.set(false), 1500);
    });
  }

  async function handleRewind(scope: RewindScope) {
    if (rewindingSig()) return;
    rewindingSig.set(true);
    try {
      await daemon.rewindAgent(props.agentId, props.item.turnId || props.item.id, scope);
      props.onRestoreDraft?.(displayText());
    } catch (err) {
      toast.error("Failed to rewind agent", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      rewindingSig.set(false);
    }
  }

  const bubbleBody = () => (
    <>
        <If when={headerLabel() || props.item.optimistic}>
          <View class="flex-row items-center gap-2" style={{ userSelect: "none" }}>
            <If when={headerLabel()}>
              {(src) => (
                <Text class="text-xs text-muted-foreground">{src()}</Text>
              )}
            </If>
            <If when={props.item.optimistic}>
              <Spinner diameter={10} tint={token("muted-foreground")} />
            </If>
          </View>
        </If>

        <If when={hasImages()}>
          <UserMessageImages
            images={imageAttachments()}
            imageSources={imageSources()}
            serverId={serverId()}
            workspaceRoot={workspaceRoot()}
          />
        </If>

        <If when={otherAttachments().length > 0}>
          <View style={{ userSelect: "none" }}>
            <UserAttachmentStrip
              attachments={otherAttachments()}
              onOpenTarget={props.onOpenTarget}
            />
          </View>
        </If>

        <If when={hasText()}>
          {(() => {
            const bodySize = () => store.settings().bodyFontSize;
            const uiSize = () => store.settings().uiFontSize;
            const isDefault = () =>
              bodySize() === DEFAULT_BODY_FONT_SIZE && uiSize() === DEFAULT_UI_FONT_SIZE;
            const pt = () => compensateUiFontScale(userMessageTargetFontSize(bodySize()), uiSize());
            return (
              <Text
                class={
                  isMobileLayout()
                    ? "text-[15px] leading-[22px] text-foreground"
                    : "text-[15px] leading-[21px] text-foreground"
                }
                style={
                  isDefault()
                    ? { userSelect: "text" }
                    : {
                        userSelect: "text",
                        fontSize: pt(),
                        lineHeight: Math.round(pt() * (isMobileLayout() ? 1.47 : 1.4)),
                      }
                }
              >
                {displayText()}
              </Text>
            );
          })()}
        </If>

        <If when={props.item.transcript}>
          {(tr) => (
            <View class="pt-1.5">
              <Text
                class="text-xs text-muted-foreground"
                style={{ userSelect: "text" }}
              >
                {tr()}
              </Text>
            </View>
          )}
        </If>

        <If when={voiceTranscriptEntries().length > 0}>
          <View class="gap-1 pt-1">
            <Each
              of={voiceTranscriptEntries().map((entry, idx) => ({ key: `${idx}:${entry.role}`, entry }))}
              key={(one) => one.key}
            >
              {(one) => (
                <Text class="text-xs text-muted-foreground" style={{ userSelect: "text" }}>
                  {one().entry.role === "unknown"
                    ? one().entry.text
                    : `${one().entry.role === "user" ? "You" : "Assistant"}: ${one().entry.text}`}
                </Text>
              )}
            </Each>
          </View>
        </If>
    </>
  );

  const bubbleClass = () =>
    `${
      isMobileLayout()
        ? "max-w-[85%] rounded-[20px] bg-ait-card-header px-4 py-3 gap-2"
        : "max-w-[85%] rounded-xl bg-ait-card-header px-4 py-3 gap-2"
    } ${props.item.optimistic ? "opacity-75" : ""}`;

  const imageOnly = () => hasImages() && !hasTextBubble();

  return (
    <If
      when={!isSystemNotice()}
      else={
        <View
          testID="system-notice-message"
          class="w-full gap-1.5 rounded-xl bg-muted/50 px-3.5 py-2.5"
        >
          <View class="flex-row items-center justify-between gap-2">
            <Text testID="user-message-origin" class="text-xs font-medium text-muted-foreground">
              {systemLabel()}
            </Text>
            <If when={systemSummary().hasDetails}>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => noticeExpandedSig.update((v) => !v)}
              >
                {noticeExpandedSig() ? "Hide details" : "Details"}
              </Button>
            </If>
          </View>
          <Text
            class="line-clamp-2 text-xs leading-[18px] text-foreground"
            style={{ userSelect: "text" }}
          >
            {systemSummary().summary}
          </Text>
          <If when={systemSummary().hasDetails && noticeExpandedSig()}>
            <Text
              class="pt-1 text-xs leading-[18px] text-muted-foreground"
              style={{ userSelect: "text" }}
            >
              {displayText()}
            </Text>
          </If>
        </View>
      }
    >
    <View class="items-end gap-1.5">
      <If
        when={!imageOnly()}
        else={
          <View class={`max-w-[85%] flex-row items-center gap-2 ${props.item.optimistic ? "opacity-75" : ""}`}>
            <If when={props.item.optimistic}>
              <Spinner diameter={10} tint={token("muted-foreground")} />
            </If>
            <UserMessageImages
              images={imageAttachments()}
              imageSources={imageSources()}
              serverId={serverId()}
              workspaceRoot={workspaceRoot()}
            />
          </View>
        }
      >
        <If
          when={isMobileLayout()}
          else={<View class={bubbleClass()}>{bubbleBody()}</View>}
        >
          <ContextMenu>
            <ContextMenuTrigger
              role="none"
              class={bubbleClass()}
              accessibilityLabel="User message"
            >
              {bubbleBody()}
            </ContextMenuTrigger>
            <ContextMenuContent>
              <If when={hasText()}>
                <MenuItem icon={CopyIcon} onSelect={handleCopy}>
                  {copiedSig() ? "Copied" : "Copy prompt"}
                </MenuItem>
              </If>
              <If when={rewindScopes().length > 0}>
                <If when={hasText()}>
                  <MenuSeparator />
                </If>
                <MenuGroupLabel>Rewind (cannot be undone)</MenuGroupLabel>
                <Each of={rewindScopes()} key={(sc) => sc}>
                  {(scope) => (
                    <MenuItem
                      icon={rewindScopeIcon(scope())}
                      disabled={rewindingSig()}
                      onSelect={() => {
                        void handleRewind(scope());
                      }}
                    >
                      {rewindScopeLabel(scope())}
                    </MenuItem>
                  )}
                </Each>
              </If>
            </ContextMenuContent>
          </ContextMenu>
        </If>
      </If>

      {/* Quiet icon-driven tail row: short clock, rewind menu icon, copy icon */}
      <View class={`flex-row items-center ${iconActionGap()}`} style={{ userSelect: "none" }}>
        <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
          {formatClockTime(props.item.createdAt)}
        </Text>
        <If when={rewindScopes().length > 0}>
          <Menu>
            <MenuTrigger>
              <IconAction
                icon={Undo2Icon}
                label="Rewind to this message"
                classList={{ "opacity-50": rewindingSig() }}
              />
            </MenuTrigger>
            <MenuContent>
              <MenuGroupLabel>This action cannot be undone</MenuGroupLabel>
              <MenuSeparator />
              <Each of={rewindScopes()} key={(s) => s}>
                {(scope) => (
                  <MenuItem
                    icon={rewindScopeIcon(scope())}
                    onSelect={() => {
                      void handleRewind(scope());
                    }}
                  >
                    {rewindScopeLabel(scope())}
                  </MenuItem>
                )}
              </Each>
            </MenuContent>
          </Menu>
        </If>
        <If when={hasText()}>
          <IconAction
            icon={copiedSig() ? CheckIcon : CopyIcon}
            label={copiedSig() ? "Copied" : "Copy prompt"}
            onPress={handleCopy}
          />
        </If>
      </View>
    </View>
    </If>
  );
}

const STREAMING_OPTIONS = { streaming: true } as const;
const STATIC_OPTIONS = { streaming: false } as const;
const ASSISTANT_CONTEXT_MENU = [
  { id: "openLink" },
  { id: "copyLink" },
  { id: "quote", label: "Quote" },
  { id: "copy", label: "Copy" },
  { id: "copyMessage", label: "Copy message" },
  { id: "forkTab", label: "Fork in a new tab" },
  { id: "forkWorkspace", label: "Fork in a new workspace" },
];

function AssistantMessageView(props: {
  readonly agentId: string;
  readonly item: Extract<StreamItem, { kind: "assistant_message" }>;
  readonly searchQuery?: string;
  readonly activeSearchMatchIndex?: number | null;
  readonly waitingApproval?: boolean;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const streamSelection = StreamSelectionContext();
  const selectedSig = signal("");
  // Where the finished selection is, for its floating bar; none while the drag still extends it.
  const selectionBox = signal<Bounds | null>(null);
  let textRef: TextViewRef | undefined;

  const agentInfo = computed(() => store.agentById(props.agentId));
  const workspaceRoot = computed(() => {
    const ag = agentInfo();
    if (!ag?.workspaceId) return undefined;
    return store.workspaces().find((w) => w.id === ag.workspaceId)?.path;
  });

  const markdownOptions = computed(() =>
    props.item.streaming ? STREAMING_OPTIONS : STATIC_OPTIONS,
  );
  // Hold a streaming message's rendered markdown steady while the user's selection touches it so
  // NSH's `<TextView>` does not drop or shift the selection; flushes live text once cleared.
  let frozenMarkdown: string | null = null;
  const displayMarkdown = computed(() => {
    const live = props.item.markdown;
    const locked =
      props.item.streaming &&
      streamSelection != null &&
      (streamSelection.isDragging() || streamSelection.isRowSelected(props.item.id));
    if (locked) {
      if (frozenMarkdown === null) frozenMarkdown = live;
      return frozenMarkdown;
    }
    frozenMarkdown = null;
    return live;
  });
  const plainText = computed(() => {
    try {
      const doc = TextView.parse(props.item.markdown);
      return TextView.plainText(doc);
    } catch {
      return props.item.markdown;
    }
  });

  const searchMatches = computed<TextViewRange[] | undefined>(() => {
    const q = props.searchQuery?.trim();
    if (!q) return undefined;
    const matches = findSearchRanges(plainText(), q);
    return matches.length > 0 ? matches : undefined;
  });

  function quotePassage(passage: string, preview?: string) {
    const attachment = buildQuoteAttachment(passage, preview);
    if (!attachment) {
      toast.error("Nothing selected to quote");
      return;
    }
    store.addComposerAttachment(props.agentId, attachment);
    toast.success("Added quote to prompt");
  }

  function handleQuoteSelection(fallbackText?: string) {
    const raw = (fallbackText ?? selectedSig()).trim();
    if (!raw) return;
    if (textRef) {
      void textRef
        .selectedText({ format: "markdown" })
        .then((md) => {
          const text = md.trim() || raw;
          if (!fitsInQuote(text)) {
            toast.error("Selection is too long to quote");
            return;
          }
          quotePassage(text, raw);
        })
        .catch(() => quotePassage(raw));
      return;
    }
    if (!fitsInQuote(raw)) {
      toast.error("Selection is too long to quote");
      return;
    }
    quotePassage(raw);
  }

  function handleLinkPress(e: TextViewLinkPressEvent) {
    const fileTarget = parseFileLinkTarget(e.url);
    if (fileTarget) {
      props.onOpenTarget?.(
        {
          kind: "file",
          path: fileTarget.path,
          lineStart: fileTarget.lineStart,
          lineEnd: fileTarget.lineEnd,
        },
        "center",
      );
      return;
    }
    if (/^(https?:|mailto:|tel:)/i.test(e.url)) {
      void openUrl(e.url).catch(() => {});
    }
  }

  const assistantTextStyles = computed<TextViewStyles | undefined>(() => {
    const settings = store.settings();
    const mono = effectiveMonoFontFamily();
    const isDefault =
      settings.bodyFontSize === DEFAULT_BODY_FONT_SIZE &&
      settings.uiFontSize === DEFAULT_UI_FONT_SIZE &&
      settings.codeFontSize === DEFAULT_CODE_FONT_SIZE &&
      !mono;
    if (isDefault) return undefined;
    const bodyPt = compensateUiFontScale(settings.bodyFontSize, settings.uiFontSize);
    const codePt = compensateUiFontScale(settings.codeFontSize, settings.uiFontSize);
    return {
      root: {
        fontSize: bodyPt,
        lineHeight: Math.round(bodyPt * 1.5),
      },
      code: {
        fontSize: Math.max(9, Number((codePt * 0.92).toFixed(2))),
        ...(mono ? { fontFamily: mono } : {}),
      },
      codeBlockCode: {
        fontSize: codePt,
        ...(mono ? { fontFamily: mono } : {}),
      },
    };
  });

  return (
    <ReadingCanvas variant="canvas" class="gap-2">
      <View>
        <StreamingTextReveal streaming={props.item.streaming} markdown={displayMarkdown()}>
          <TextView
            ref={textRef}
            markdown={displayMarkdown()}
            selectable
            links="report"
            options={markdownOptions()}
            styles={assistantTextStyles()}
            searchMatches={searchMatches()}
            currentSearchMatch={props.activeSearchMatchIndex ?? undefined}
            contextMenu={ASSISTANT_CONTEXT_MENU}
            onSelectionChange={(event) => {
              if (streamSelection) return;
              selectedSig.set(event.text);
              selectionBox.set(event.dragging || !event.text ? null : (event.bounds ?? null));
            }}
            onContextMenuSelect={(event) => {
              if (event.id === "quote") {
                if (streamSelection?.hasSelection()) {
                  streamSelection.quote();
                } else {
                  handleQuoteSelection();
                }
              } else if (event.id === "copy") {
                if (streamSelection?.hasSelection()) {
                  void streamSelection.copy(false);
                }
              } else if (event.id === "copyMessage") {
                void Clipboard.write({ text: props.item.markdown }).catch(() =>
                  Clipboard.writeText(props.item.markdown),
                );
              } else if (event.id === "forkTab" || event.id === "forkWorkspace") {
                const newWorkspace = event.id === "forkWorkspace";
                void daemon
                  .forkAgent(props.agentId, { turnId: props.item.turnId, newWorkspace })
                  .then((forked) => {
                    if (!newWorkspace) {
                      props.onOpenTarget?.({ kind: "agent", agentId: forked.id }, "center");
                    }
                  })
                  .catch((err) => {
                    toast.error("Failed to fork turn", {
                      description: err instanceof Error ? err.message : String(err),
                    });
                  });
              }
            }}
            onLinkPress={handleLinkPress}
            renderImage={(image, ctx) => (
              <AssistantReplyImage
                src={image.src}
                alt={image.alt ?? undefined}
                title={image.title ?? undefined}
                serverId={agentInfo()?.serverId}
                workspaceRoot={workspaceRoot()}
                width={typeof image.width === "number" ? image.width : undefined}
                height={typeof image.height === "number" ? image.height : undefined}
                inLink={ctx.link != null}
              />
            )}
            renderCodeBlock={(block) => (
              <StreamCodeBlock
                block={block}
                streaming={props.item.streaming}
                renderMermaidSvg={props.renderMermaidSvg}
                onQuoteCode={(code, language) =>
                  quotePassage(fenceCode(code, language), code)
                }
              />
            )}
          />
        </StreamingTextReveal>
        <If when={streamSelection ? null : selectionBox()}>
          {(box) => (
            <SelectionActionBar
              text={selectedSig()}
              bounds={box()}
              onQuote={(text) => handleQuoteSelection(text)}
              onClear={() => selectionBox.set(null)}
            />
          )}
        </If>
      </View>

      <If when={props.item.changes && props.item.changes.files.length > 0}>
        <TurnChangesCard
          agentId={props.agentId}
          changes={props.item.changes!}
          onOpenTarget={props.onOpenTarget}
        />
      </If>

      {/* While it is still being written, the one line under the conversation speaks for the turn. */}
      <If when={!props.item.streaming}>
      <TurnFooter
        agentId={props.agentId}
        turnId={props.item.turnId}
        markdown={props.item.markdown}
        streaming={false}
        startedAt={props.item.createdAt}
        elapsedMs={props.item.elapsedMs}
        completedAt={props.item.completedAt}
        outcome={props.item.outcome}
        waitingApproval={props.waitingApproval}
        onOpenTarget={props.onOpenTarget}
      />
      </If>
    </ReadingCanvas>
  );
}

function TodoListItemView(props: {
  readonly item: Extract<StreamItem, { kind: "todo_list" }>;
}) {
  const completedCount = computed(
    () => props.item.items.filter((t) => t.status === "completed").length,
  );

  return (
    <ReadingCanvas
      variant={isMobileLayout() ? "elevated" : "canvas"}
      class={
        isMobileLayout()
          ? "rounded-2xl px-4 py-3.5 gap-2.5"
          : "rounded-(--radius) bg-muted/60 px-4 py-3 gap-2"
      }
    >
      <View class="flex-row items-center justify-between gap-2" style={{ userSelect: "none" }}>
        <Text class="text-xs font-medium text-foreground">Tasks</Text>
        <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
          {`${completedCount()}/${props.item.items.length}`}
        </Text>
      </View>
      <View class="gap-1.5">
        <Each of={props.item.items} key={(t) => t.id}>
          {(todo) => (
            <View class="flex-row items-center gap-2">
              <If
                when={todo().status === "in_progress"}
                else={
                  <View
                    class={`h-2 w-2 rounded-full ${
                      todo().status === "completed"
                        ? "bg-success"
                        : "bg-muted-foreground/40"
                    }`}
                  />
                }
              >
                <Spinner diameter={10} tint={token("muted-foreground")} />
              </If>
              <Text
                class={`flex-1 text-xs ${
                  todo().status === "completed"
                    ? "text-muted-foreground line-through"
                    : "text-foreground"
                }`}
              >
                {todo().text}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </ReadingCanvas>
  );
}

function NotificationItemView(props: {
  readonly item: Extract<StreamItem, { kind: "notification" }>;
}) {
  const dotClass = computed(() => {
    switch (props.item.level) {
      case "error":
        return "bg-destructive";
      case "warning":
        return "bg-primary";
      case "success":
        return "bg-primary";
      default:
        return "bg-muted-foreground";
    }
  });

  const titleClass = computed(() =>
    props.item.level === "error"
      ? "text-xs font-medium text-destructive"
      : "text-xs font-medium text-foreground",
  );

  return (
    <If
      when={props.item.quotaFailureId}
      else={
        <View class="rounded-(--radius) bg-muted/40 px-3.5 py-2.5 gap-1">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <View class={`h-1.5 w-1.5 rounded-full ${dotClass()}`} />
              <Text class={titleClass()} style={{ numberOfLines: 1 }}>
                {props.item.title}
              </Text>
            </View>
            <If when={props.item.handoffGroupId}>
              <Text class="text-xs text-muted-foreground" style={{ userSelect: "none" }}>Handoff</Text>
            </If>
          </View>
          <If when={props.item.body}>
            {(body) => (
              <Text
                class="text-xs text-muted-foreground pl-3.5"
                style={{ userSelect: "text" }}
              >
                {body()}
              </Text>
            )}
          </If>
        </View>
      }
    >
      <QuotaFailureNotice
        message={props.item.body ? `${props.item.title}\n${props.item.body}` : props.item.title}
      />
    </If>
  );
}

/**
 * The context was shortened: one quiet line in the column of the steps, never a rule across the
 * conversation. What it holds opens below it, if the provider gave it.
 */
function CompactionItemView(props: {
  readonly item: Extract<StreamItem, { kind: "compaction" }>;
}) {
  const expandedSig = signal(false);
  const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
  const title = () => {
    if (props.item.status === "loading") return "Compacting context";
    if (props.item.status === "failed") return "Context compaction failed";
    if (props.item.trigger === "auto") return "Context automatically compacted";
    if (props.item.trigger === "manual") return "Context manually compacted";
    return "Context compacted";
  };
  const size = computed(() => {
    const { tokensBefore: before, tokensAfter: after } = props.item;
    if (!before) return "";
    return after ? `${tokens(before)} → ${tokens(after)} tokens` : `${tokens(before)} tokens`;
  });

  return (
    <TraceQuietRow
      testID={`compaction-row-${props.item.id}`}
      icon={ListChevronsDownUpIcon}
      title={title()}
      detail={size() || null}
      running={props.item.status === "loading"}
      error={props.item.status === "failed"}
      expandable={Boolean(props.item.summary)}
      open={expandedSig()}
      onOpenChange={(open) => expandedSig.set(open)}
    >
      <TextView markdown={props.item.summary ?? ""} selectable />
    </TraceQuietRow>
  );
}

function VoiceItemView(props: {
  readonly item: Extract<StreamItem, { kind: "voice" }>;
}) {
  const isUser = computed(() => props.item.direction === "user");
  const statusLabel = computed(() => {
    switch (props.item.status) {
      case "recording":
        return "Recording...";
      case "transcribing":
        return "Transcribing...";
      case "playing":
        return "Playing";
      case "error":
        return "Audio error";
      default:
        return "Voice note";
    }
  });

  return (
    <View class={isUser() ? "items-end" : "items-start"}>
      <ReadingCanvas
        variant={isMobileLayout() ? "elevated" : "canvas"}
        class={
          isMobileLayout()
            ? "max-w-[80%] rounded-(--radius) px-3.5 py-2.5 gap-1.5"
            : "max-w-[80%] rounded-(--radius) bg-muted/60 px-3.5 py-2.5 gap-1.5"
        }
      >
        <View class="flex-row items-center gap-2" style={{ userSelect: "none" }}>
          <If
            when={
              props.item.status === "recording" ||
              props.item.status === "transcribing"
            }
            else={
              <View
                class={`h-2 w-2 rounded-full ${
                  props.item.status === "error"
                    ? "bg-destructive"
                    : "bg-primary"
                }`}
              />
            }
          >
            <Spinner diameter={12} tint={token("muted-foreground")} />
          </If>
          <Text class="text-xs font-medium text-foreground">
            {isUser() ? "Voice" : "Spoke"}
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {formatDurationMs(props.item.durationMs)}
          </Text>
          <Badge
            size="sm"
            tone={props.item.status === "error" ? "destructive" : "neutral"}
          >
            {statusLabel()}
          </Badge>
        </View>
        <If when={props.item.transcript}>
          {(tr) => (
            <Text
              class="text-xs text-muted-foreground"
              style={{ userSelect: "text" }}
            >
              {tr()}
            </Text>
          )}
        </If>
      </ReadingCanvas>
    </View>
  );
}

/**
 * Renders one grouped timeline row inside the reading column.
 */
export function MessageTurnRow(props: MessageTurnRowProps) {
  const store = AitStoreContext();
  const maxWidth = computed(() => store.settings().readingMaxWidth || 820);
  // Switch only on the primitive row kind so streaming updates to an existing row flow through
  // reactive props instead of remounting `<TextView>` and wiping active text selection.
  const rowKind = computed(() =>
    props.row.kind === "work_group" ? "work_group" : props.row.item.kind,
  );

  function stickyWorkGroup(initial: Extract<TimelineRow, { kind: "work_group" }>) {
    let last = initial;
    return () => {
      if (props.row.kind === "work_group") last = props.row;
      return last;
    };
  }

  function stickyItem<K extends StreamItem["kind"]>(initial: Extract<StreamItem, { kind: K }>) {
    let last = initial;
    return () => {
      if (props.row.kind === "item" && props.row.item.kind === initial.kind) {
        last = props.row.item as Extract<StreamItem, { kind: K }>;
      }
      return last;
    };
  }

  return (
    <View
      class="w-full self-center"
      style={{ maxWidth: maxWidth() }}
    >
      {(() => {
        const kind = rowKind();
        if (kind === "work_group") {
          const wg = stickyWorkGroup(
            untracked(() => props.row) as Extract<TimelineRow, { kind: "work_group" }>,
          );
          return (
            <WorkGroup
              groupId={wg().id}
              agentId={props.agentId}
              items={wg().items}
              closedByFollowingItem={wg().closedByFollowingItem}
              turnState={props.turnState}
              detailLevel={props.detailLevel}
              expansionStore={props.expansionStore}
              onOpenTarget={props.onOpenTarget}
            />
          );
        }
        const initialItem = (
          untracked(() => props.row) as Extract<TimelineRow, { kind: "item" }>
        ).item;
        switch (kind) {
          case "user_message": {
            const item = stickyItem<"user_message">(
              initialItem as Extract<StreamItem, { kind: "user_message" }>,
            );
            return (
              <UserMessageView
                agentId={props.agentId}
                item={item()}
                onOpenTarget={props.onOpenTarget}
                onRestoreDraft={props.onRestoreDraft}
              />
            );
          }
          case "assistant_message": {
            const item = stickyItem<"assistant_message">(
              initialItem as Extract<StreamItem, { kind: "assistant_message" }>,
            );
            return (
              <AssistantMessageView
                agentId={props.agentId}
                item={item()}
                searchQuery={props.searchQuery}
                activeSearchMatchIndex={props.activeSearchMatchIndex}
                waitingApproval={props.waitingApproval}
                onOpenTarget={props.onOpenTarget}
                renderMermaidSvg={props.renderMermaidSvg}
              />
            );
          }
          case "thought": {
            const item = stickyItem<"thought">(
              initialItem as Extract<StreamItem, { kind: "thought" }>,
            );
            return <ThinkingGroup thoughts={[item()]} />;
          }
          case "tool_call": {
            const item = stickyItem<"tool_call">(
              initialItem as Extract<StreamItem, { kind: "tool_call" }>,
            );
            return (
              <ToolCallGroup
                agentId={props.agentId}
                tools={[item()]}
                onOpenTarget={props.onOpenTarget}
              />
            );
          }
          case "todo_list": {
            const item = stickyItem<"todo_list">(
              initialItem as Extract<StreamItem, { kind: "todo_list" }>,
            );
            return <TodoListItemView item={item()} />;
          }
          case "notification": {
            const item = stickyItem<"notification">(
              initialItem as Extract<StreamItem, { kind: "notification" }>,
            );
            return <NotificationItemView item={item()} />;
          }
          case "compaction": {
            const item = stickyItem<"compaction">(
              initialItem as Extract<StreamItem, { kind: "compaction" }>,
            );
            return <CompactionItemView item={item()} />;
          }
          case "turn_changes": {
            const item = stickyItem<"turn_changes">(
              initialItem as Extract<StreamItem, { kind: "turn_changes" }>,
            );
            return (
              <TurnChangesCard
                agentId={props.agentId}
                changes={item().changes}
                onOpenTarget={props.onOpenTarget}
              />
            );
          }
          case "voice": {
            const item = stickyItem<"voice">(
              initialItem as Extract<StreamItem, { kind: "voice" }>,
            );
            return <VoiceItemView item={item()} />;
          }
        }
      })()}
    </View>
  );
}

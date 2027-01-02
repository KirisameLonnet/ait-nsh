// Unified cross-message selection, Markdown-preserving copy, and quoting across a virtualized
// conversation `List`.
//
// NSH's outer `<View selectable>` handles pointer drag, edge auto-scroll, double/triple-click,
// Shift+click, and unified highlighting across rows, reporting `anchor` and `focus` by row key
// and UTF-16 offset. This module reconstructs the full ordered Markdown copy text — including
// virtualized rows currently unmounted between `anchor` and `focus` — while excluding UI chrome
// (buttons, timestamps, durations, and "Worked for").

import type { Bounds, Point, ReadonlyListSource, TextSelectionEndpoint, ViewProps, ViewRef } from "nsh";
import { batch, Clipboard, computed, context, effect, keymap, signal } from "nsh";
import {
  TextView,
  type TextViewBlock,
  type TextViewInline,
  type TextViewListItem,
  type TextViewTable,
} from "nsh/base";

import type { StreamItem, WorkDetailLevel } from "@/contracts";
import { toast } from "@/ui";

import { buildQuoteAttachment, fenceCode, fitsInQuote } from "./selection-quote";
import {
  extractReasoningFirstLine,
  formatDurationMs,
  formatToolTitle,
  projectWorkGroup,
  type ProcessStreamItem,
  type ThoughtStreamItem,
  type TimelineRow,
  type ToolCallStreamItem,
  type TurnActivityState,
  type WorkDetailExpansionStore,
} from "./work-details";

export type StreamSelectionChangeEvent = Parameters<NonNullable<ViewProps["onSelectionChange"]>>[0];

export interface StreamSelectionRowContext {
  readonly detailLevel: WorkDetailLevel;
  readonly autoExpandReasoning: boolean;
  readonly turnStates: ReadonlyMap<string, TurnActivityState>;
  readonly expansionStore?: WorkDetailExpansionStore;
  readonly pendingPlanIds?: ReadonlySet<string>;
}

interface TextSegment {
  /** Plain text matching NSH's rendered UTF-16 copy text for offset mapping. */
  readonly plain: string;
  /** Markdown-readable text emitted when this segment is copied. */
  readonly markdown: string;
  /** Separator after this segment in NSH's rendered plain text. */
  readonly plainSepAfter?: string;
  /** Optional custom slicer when only part of this segment is selected. */
  readonly slice?: (start: number, end: number, spansMultipleSegments: boolean) => string;
}

// ============================================================================
// Inline & Block Markdown Reconstruction for `TextView` AST
// ============================================================================

function inlinePlain(nodes: readonly TextViewInline[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "keyboard":
        out += node.text;
        break;
      case "code":
        out += node.code;
        break;
      case "math":
        out += node.tex;
        break;
      case "break":
        out += "\n";
        break;
      case "footnoteReference":
        out += `[${node.label}]`;
        break;
      case "image":
        break;
      case "custom":
        out += node.content ? inlinePlain(node.content) : (node.text ?? "");
        break;
      default:
        out += inlinePlain(node.content);
        break;
    }
  }
  return out;
}

function inlineCodeMarkdown(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  const pad = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${ticks}${pad}${code}${pad}${ticks}`;
}

function inlineMarkdown(nodes: readonly TextViewInline[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "keyboard":
        out += inlineCodeMarkdown(node.text);
        break;
      case "code":
        out += inlineCodeMarkdown(node.code);
        break;
      case "strong":
        out += `**${inlineMarkdown(node.content)}**`;
        break;
      case "emphasis":
        out += `*${inlineMarkdown(node.content)}*`;
        break;
      case "strikethrough":
        out += `~~${inlineMarkdown(node.content)}~~`;
        break;
      case "link": {
        const label = inlineMarkdown(node.content);
        out += !label || label === node.url ? node.url : `[${label}](${node.url})`;
        break;
      }
      case "math":
        out += `$${node.tex}$`;
        break;
      case "break":
        out += "\n";
        break;
      case "footnoteReference":
        out += `[^${node.label}]`;
        break;
      case "image":
        if (node.alt) out += `![${node.alt}](${node.src})`;
        break;
      case "custom":
        out += node.content ? inlineMarkdown(node.content) : (node.text ?? "");
        break;
      default:
        out += inlineMarkdown(node.content);
        break;
    }
  }
  return out;
}

const UNORDERED_MARKERS = ["•", "◦", "▪"] as const;

function flattenListItems(
  items: readonly TextViewListItem[],
  ordered: boolean,
  startNum: number,
  depth: number,
): TextSegment[] {
  const out: TextSegment[] = [];
  const indent = "  ".repeat(depth);
  const bullet = UNORDERED_MARKERS[Math.min(depth, UNORDERED_MARKERS.length - 1)]!;

  items.forEach((item, idx) => {
    const num = startNum + idx;
    const plainPrefix = ordered ? `${num}. ` : `${bullet} `;
    const taskPrefix =
      item.checked === true ? "[x] " : item.checked === false ? "[ ] " : "";
    const mdPrefix = ordered ? `${indent}${num}. ${taskPrefix}` : `${indent}- ${taskPrefix}`;

    const ownBlocks: TextViewBlock[] = [];
    const nestedLists: Extract<TextViewBlock, { type: "list" }>[] = [];
    for (const child of item.children) {
      if (child.type === "list") nestedLists.push(child);
      else ownBlocks.push(child);
    }

    const ownSegments = blocksToSegments(ownBlocks);
    const plainBody = ownSegments.map((s) => s.plain).join("\n");
    const mdBody = ownSegments.map((s) => s.markdown).join("\n");

    const plain = `${plainPrefix}${plainBody}`;
    const markdown = `${mdPrefix}${mdBody}`;

    out.push({
      plain,
      markdown,
      plainSepAfter: "\n",
      slice: (start, end, spansMultiple) => {
        if (start <= 0 && end >= plain.length) return markdown;
        const bodyStart = Math.max(0, start - plainPrefix.length);
        const bodyEnd = Math.max(bodyStart, end - plainPrefix.length);
        const slicedBody = plainBody.slice(bodyStart, bodyEnd);
        if (!slicedBody) return "";
        // Keep the Markdown list marker when the selection includes the item's start or crosses items.
        if (start <= plainPrefix.length || spansMultiple) {
          return `${mdPrefix}${slicedBody}`;
        }
        return slicedBody;
      },
    });

    for (const nested of nestedLists) {
      out.push(...flattenListItems(nested.items, Boolean(nested.ordered), nested.start ?? 1, depth + 1));
    }
  });

  return out;
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function tableAlignRule(align: ("none" | "left" | "center" | "right") | undefined): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

function tableToSegment(table: TextViewTable): TextSegment {
  const rows: {
    readonly plain: string;
    readonly markdown: string;
    readonly isHeader: boolean;
  }[] = [];

  const colCount = Math.max(
    table.head.length,
    ...(table.rows ?? []).map((r) => r.length),
  );

  if (table.head.length > 0) {
    const plainCells = table.head.map((c) => inlinePlain(c.content));
    const mdCells = table.head.map((c) => escapeTableCell(inlineMarkdown(c.content)));
    rows.push({
      plain: plainCells.join("\t"),
      markdown: `| ${mdCells.join(" | ")} |`,
      isHeader: true,
    });
  }

  for (const row of table.rows ?? []) {
    const plainCells = row.map((c) => inlinePlain(c.content));
    const mdCells = row.map((c) => escapeTableCell(inlineMarkdown(c.content)));
    rows.push({
      plain: plainCells.join("\t"),
      markdown: `| ${mdCells.join(" | ")} |`,
      isHeader: false,
    });
  }

  const sepRow =
    colCount > 0
      ? `| ${Array.from({ length: colCount }, (_, i) => tableAlignRule(table.align?.[i])).join(" | ")} |`
      : "";

  const formatRows = (selected: typeof rows) => {
    const lines: string[] = [];
    for (const r of selected) {
      lines.push(r.markdown);
      if (r.isHeader && sepRow) lines.push(sepRow);
    }
    return lines.join("\n");
  };

  const plain = rows.map((r) => r.plain).join("\n");
  const markdown = formatRows(rows);

  return {
    plain,
    markdown,
    slice: (start, end, spansMultiple) => {
      if (start <= 0 && end >= plain.length) return markdown;
      // Map character offsets to table rows.
      const picked: typeof rows = [];
      let cursor = 0;
      for (const r of rows) {
        const rStart = cursor;
        const rEnd = rStart + r.plain.length;
        if (end > rStart && start < rEnd) {
          const s = Math.max(0, start - rStart);
          const e = Math.min(r.plain.length, end - rStart);
          if (s === 0 && e === r.plain.length) {
            picked.push(r);
          } else if (!spansMultiple && picked.length === 0 && end <= rEnd) {
            // Single partial cell/row slice: return the exact selected text.
            return r.plain.slice(s, e);
          } else {
            picked.push({
              plain: r.plain.slice(s, e),
              markdown: r.plain.slice(s, e).includes("\t")
                ? `| ${r.plain.slice(s, e).split("\t").map(escapeTableCell).join(" | ")} |`
                : r.plain.slice(s, e),
              isHeader: r.isHeader && s === 0 && e === r.plain.length,
            });
          }
        }
        cursor = rEnd + 1; // "\n"
      }
      if (picked.length === 0) return "";
      const allTableRows = picked.every((r) => r.markdown.startsWith("|"));
      return allTableRows ? formatRows(picked) : picked.map((r) => r.markdown).join("\n");
    },
  };
}

function blocksToSegments(blocks: readonly TextViewBlock[]): TextSegment[] {
  const out: TextSegment[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const next = blocks[i + 1];
    switch (block.type) {
      case "paragraph": {
        const plain = inlinePlain(block.content);
        const markdown = inlineMarkdown(block.content);
        out.push({
          plain,
          markdown,
          plainSepAfter: "\n\n",
          slice: (start, end) =>
            start <= 0 && end >= plain.length ? markdown : plain.slice(start, end),
        });
        break;
      }
      case "heading": {
        const plain = inlinePlain(block.content);
        const markdown = `${"#".repeat(block.level)} ${inlineMarkdown(block.content)}`;
        out.push({
          plain,
          markdown,
          plainSepAfter: "\n\n",
          slice: (start, end) =>
            start <= 0 && end >= plain.length ? markdown : plain.slice(start, end),
        });
        break;
      }
      case "list": {
        const items = flattenListItems(block.items, Boolean(block.ordered), block.start ?? 1, 0);
        if (items.length > 0) {
          const last = items[items.length - 1]!;
          // NSH separates a list from a following table by a single "\n", and from prose by "\n\n".
          items[items.length - 1] = {
            ...last,
            plainSepAfter: next?.type === "table" ? "\n" : "\n\n",
          };
          out.push(...items);
        }
        break;
      }
      case "codeBlock": {
        const code = block.code.replace(/\n$/, "");
        const markdown = fenceCode(code, block.language);
        out.push({
          plain: code,
          markdown,
          plainSepAfter: "\n\n",
          slice: (start, end, spansMultiple) => {
            if (start <= 0 && end >= code.length) return markdown;
            const part = code.slice(start, end);
            if (!part) return "";
            // Crossing out of the code block or selecting multiple lines keeps Markdown fencing.
            if (spansMultiple || part.includes("\n")) {
              return fenceCode(part, block.language);
            }
            return part;
          },
        });
        break;
      }
      case "table": {
        out.push({
          ...tableToSegment(block),
          plainSepAfter: "\n\n",
        });
        break;
      }
      case "blockquote": {
        const inner = blocksToSegments(block.children);
        const plain = inner.map((s) => s.plain).join("\n\n");
        const alertLine = block.alert ? `> [!${block.alert.toUpperCase()}]\n` : "";
        const mdBody = inner
          .map((s) => s.markdown)
          .join("\n\n")
          .split("\n")
          .map((line) => (line.length > 0 ? `> ${line}` : ">"))
          .join("\n");
        const markdown = `${alertLine}${mdBody}`;
        out.push({
          plain,
          markdown,
          plainSepAfter: "\n\n",
          slice: (start, end) =>
            start <= 0 && end >= plain.length ? markdown : plain.slice(start, end),
        });
        break;
      }
      case "math": {
        const plain = block.tex;
        const markdown = `$$\n${block.tex}\n$$`;
        out.push({
          plain,
          markdown,
          plainSepAfter: "\n\n",
          slice: (start, end) =>
            start <= 0 && end >= plain.length ? markdown : plain.slice(start, end),
        });
        break;
      }
      case "details": {
        const summaryPlain = inlinePlain(block.summary);
        const summaryMd = inlineMarkdown(block.summary);
        if (summaryPlain) {
          out.push({ plain: summaryPlain, markdown: summaryMd, plainSepAfter: "\n\n" });
        }
        if (block.open) {
          out.push(...blocksToSegments(block.children));
        }
        break;
      }
      case "custom": {
        const plain = block.content ? inlinePlain(block.content) : (block.text ?? "");
        const markdown = block.content ? inlineMarkdown(block.content) : (block.text ?? "");
        if (plain) out.push({ plain, markdown, plainSepAfter: "\n\n" });
        break;
      }
      case "rule":
        break;
    }
  }
  return out;
}

function assistantSegments(markdown: string): TextSegment[] {
  if (!markdown) return [];
  try {
    const doc = TextView.parse(markdown);
    const segments = blocksToSegments(doc.blocks);
    if (segments.length > 0) return segments;
  } catch {
    // Fall back to raw markdown text when parsing fails.
  }
  return [{ plain: markdown, markdown }];
}

// ============================================================================
// TimelineRow Segment Extraction (All 9 StreamItem Kinds + WorkGroups)
// ============================================================================

function thoughtTitleForCopy(thought: ThoughtStreamItem): string {
  if (thought.streaming) return "Thinking...";
  const dur = formatDurationMs(thought.elapsedMs);
  return dur ? `Thought for ${dur}` : "Thought";
}

function filterVisibleProcessItems(
  items: readonly ProcessStreamItem[],
  pendingPlanIds?: ReadonlySet<string>,
): readonly ProcessStreamItem[] {
  return items.filter((item) => {
    if (item.kind === "thought") {
      return item.streaming || item.text.trim().length > 0;
    }
    if (item.pendingPlanPermissionId && pendingPlanIds?.has(item.pendingPlanPermissionId)) {
      return false;
    }
    return true;
  });
}

function workGroupSegments(
  row: Extract<TimelineRow, { kind: "work_group" }>,
  ctx: StreamSelectionRowContext,
): TextSegment[] {
  const visible = filterVisibleProcessItems(row.items, ctx.pendingPlanIds);
  if (visible.length === 0) return [];

  const turnState: TurnActivityState = ctx.turnStates.get(row.turnId) ?? {
    turnId: row.turnId,
    isActive: visible.some((item) =>
      item.kind === "thought"
        ? item.streaming
        : item.status === "running" || item.status === "pending",
    ),
    isCompleted: !visible.some((item) =>
      item.kind === "thought"
        ? item.streaming
        : item.status === "running" || item.status === "pending",
    ),
    hasError: visible.some((item) => item.kind === "tool_call" && item.status === "error"),
    waitingApproval: visible.some((item) => item.kind === "tool_call" && item.status === "pending"),
  };

  const manualGroupOpen = ctx.expansionStore ? ctx.expansionStore.groupSignal(row.id)() : null;
  const isItemOpen = (id: string) => (ctx.expansionStore ? ctx.expansionStore.itemSignal(id)() : null);

  const projection = projectWorkGroup({
    items: visible,
    level: ctx.detailLevel,
    turnState,
    closedByFollowingItem: row.closedByFollowingItem,
    autoExpandReasoning: ctx.autoExpandReasoning,
    manualGroupOpen,
    hasOpenItem: () => visible.some((item) => isItemOpen(item.id) === true),
  });

  const singleTool: ToolCallStreamItem | null =
    visible.length === 1 && visible[0]!.kind === "tool_call" ? visible[0]! : null;

  const combinedHeaderText = () => {
    if (projection.headerLiveDetail) {
      if (projection.isSingleTool) return projection.headerLiveDetail;
      return `${projection.headerTitle} · ${projection.headerLiveDetail}`;
    }
    if (projection.isSingleTool && singleTool && (singleTool.status === "error" || singleTool.status === "pending")) {
      return formatToolTitle(singleTool, true);
    }
    return projection.headerTitle;
  };

  const out: TextSegment[] = [];
  const pushLine = (text: string) => {
    const trimmed = text.trim();
    if (trimmed) out.push({ plain: trimmed, markdown: trimmed, plainSepAfter: "\n" });
  };

  const pushItem = (item: ProcessStreamItem) => {
    if (item.kind === "tool_call") {
      pushLine(formatToolTitle(item, projection.denseToolTitles));
      return;
    }
    const manual = isItemOpen(item.id);
    const expanded = manual !== null ? manual : projection.thoughtDisplay === "expanded_full";
    pushLine(thoughtTitleForCopy(item));
    if (expanded) {
      out.push(...assistantSegments(item.text.trim()));
    } else if (projection.thoughtDisplay === "collapsed_preview") {
      const preview = extractReasoningFirstLine(item.text);
      if (preview) pushLine(preview);
    }
  };

  if (projection.presentation === "flat") {
    for (const item of visible) pushItem(item);
    return out;
  }

  if (projection.isThoughtOnly) {
    pushLine(projection.headerTitle);
    if (!projection.groupExpanded && projection.headerReasoningPreview) {
      pushLine(projection.headerReasoningPreview);
    }
    if (projection.groupExpanded) {
      const combined = visible
        .filter((i): i is ThoughtStreamItem => i.kind === "thought")
        .map((t) => t.text.trim())
        .filter(Boolean)
        .join("\n\n");
      if (combined) out.push(...assistantSegments(combined));
    }
    return out;
  }

  if (projection.isSingleTool && singleTool) {
    pushLine(combinedHeaderText());
    return out;
  }

  pushLine(combinedHeaderText());
  if (!projection.groupExpanded && projection.headerReasoningPreview) {
    pushLine(projection.headerReasoningPreview);
  }
  if (projection.groupExpanded) {
    for (const item of visible) pushItem(item);
  }
  for (const tool of projection.surfacedItems) {
    pushLine(formatToolTitle(tool, true));
  }
  return out;
}

function itemSegments(item: StreamItem, ctx: StreamSelectionRowContext): TextSegment[] {
  switch (item.kind) {
    case "user_message": {
      const out: TextSegment[] = [];
      if (item.text.trim().length > 0) {
        out.push({ plain: item.text, markdown: item.text, plainSepAfter: "\n\n" });
      }
      if (item.transcript) {
        out.push({ plain: item.transcript, markdown: item.transcript, plainSepAfter: "\n\n" });
      }
      for (const entry of item.voiceTranscript ?? []) {
        const line =
          entry.role === "unknown"
            ? entry.text
            : `${entry.role === "user" ? "You" : "Assistant"}: ${entry.text}`;
        out.push({ plain: line, markdown: line, plainSepAfter: "\n" });
      }
      return out;
    }
    case "assistant_message":
      return assistantSegments(item.markdown);
    case "thought": {
      const out: TextSegment[] = [{ plain: thoughtTitleForCopy(item), markdown: thoughtTitleForCopy(item), plainSepAfter: "\n\n" }];
      if (item.text.trim()) out.push(...assistantSegments(item.text.trim()));
      return out;
    }
    case "tool_call": {
      const title = formatToolTitle(item, ctx.detailLevel === "detailed" || ctx.detailLevel === "verbose");
      return title ? [{ plain: title, markdown: title }] : [];
    }
    case "todo_list":
      return item.items.map((todo) => ({
        plain: todo.text,
        markdown: `- [${todo.status === "completed" ? "x" : " "}] ${todo.text}`,
        plainSepAfter: "\n",
      }));
    case "notification": {
      const out: TextSegment[] = [];
      if (item.title) out.push({ plain: item.title, markdown: item.title, plainSepAfter: "\n" });
      if (item.body) out.push({ plain: item.body, markdown: item.body, plainSepAfter: "\n\n" });
      return out;
    }
    case "compaction": {
      const title =
        item.status === "loading"
          ? "Compacting context"
          : item.status === "failed"
            ? "Context compaction failed"
            : "Context compacted";
      const out: TextSegment[] = [{ plain: title, markdown: title, plainSepAfter: "\n\n" }];
      if (item.summary) out.push(...assistantSegments(item.summary));
      return out;
    }
    case "turn_changes":
      return [];
    case "voice":
      return item.transcript ? [{ plain: item.transcript, markdown: item.transcript }] : [];
  }
}

export function extractRowSegments(
  row: TimelineRow,
  ctx: StreamSelectionRowContext,
): readonly TextSegment[] {
  if (row.kind === "work_group") return workGroupSegments(row, ctx);
  return itemSegments(row.item, ctx);
}

/** Joins segments with blank lines between prose/blocks and single newlines between list/tool lines. */
function joinMarkdownSegments(segments: readonly { readonly markdown: string; readonly plainSepAfter?: string }[]): string {
  const nonEmpty = segments.filter((s) => s.markdown.length > 0);
  if (nonEmpty.length === 0) return "";
  let out = nonEmpty[0]!.markdown;
  for (let i = 1; i < nonEmpty.length; i++) {
    const prev = nonEmpty[i - 1]!;
    const sep = prev.plainSepAfter === "\n" ? "\n" : "\n\n";
    out += sep + nonEmpty[i]!.markdown;
  }
  return out;
}

/** Full Markdown-readable copy text for one timeline row. */
export function extractRowCopyText(row: TimelineRow, ctx: StreamSelectionRowContext): string {
  return joinMarkdownSegments(extractRowSegments(row, ctx));
}

/** Plain UTF-16 length of a row matching NSH's selection offsets. */
function rowPlainLength(segments: readonly TextSegment[]): number {
  let len = 0;
  for (let i = 0; i < segments.length; i++) {
    len += segments[i]!.plain.length;
    if (i < segments.length - 1) {
      len += (segments[i]!.plainSepAfter ?? "\n\n").length;
    }
  }
  return len;
}

/** Slices a single row by UTF-16 offsets into Markdown-readable text. */
export function sliceRowCopyText(
  row: TimelineRow,
  ctx: StreamSelectionRowContext,
  startOffset: number,
  endOffset: number,
  spansMultipleRows: boolean,
): string {
  const segments = extractRowSegments(row, ctx);
  if (segments.length === 0) return "";

  const totalLen = rowPlainLength(segments);
  const clampedStart = Math.max(0, Math.min(startOffset, totalLen));
  const clampedEnd = Math.max(clampedStart, Math.min(endOffset, totalLen));
  if (clampedEnd <= clampedStart) return "";

  if (clampedStart === 0 && clampedEnd >= totalLen) {
    return joinMarkdownSegments(segments);
  }

  const chosen: { readonly markdown: string; readonly plainSepAfter?: string }[] = [];
  let cursor = 0;
  let touchedSegments = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const segStart = cursor;
    const segEnd = segStart + seg.plain.length;
    if (clampedEnd > segStart && clampedStart < segEnd) touchedSegments++;
    cursor = segEnd + (i < segments.length - 1 ? (seg.plainSepAfter ?? "\n\n").length : 0);
  }

  const multi = spansMultipleRows || touchedSegments > 1;
  cursor = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const segStart = cursor;
    const segEnd = segStart + seg.plain.length;
    if (clampedEnd > segStart && clampedStart < segEnd) {
      const localStart = Math.max(0, clampedStart - segStart);
      const localEnd = Math.min(seg.plain.length, clampedEnd - segStart);
      const text = seg.slice
        ? seg.slice(localStart, localEnd, multi)
        : localStart === 0 && localEnd >= seg.plain.length
          ? seg.markdown
          : seg.plain.slice(localStart, localEnd);
      if (text.length > 0) {
        chosen.push({ markdown: text, plainSepAfter: seg.plainSepAfter });
      }
    }
    cursor = segEnd + (i < segments.length - 1 ? (seg.plainSepAfter ?? "\n\n").length : 0);
  }

  return joinMarkdownSegments(chosen);
}

export interface SelectionEndpoints {
  readonly anchor: TextSelectionEndpoint;
  readonly focus: TextSelectionEndpoint;
}

export interface ResolvedSelection {
  readonly text: string;
  readonly backward: boolean;
  readonly spansMultipleRows: boolean;
}

/**
 * Resolves the full ordered Markdown text across all rows between `anchor` and `focus`,
 * including rows currently unmounted by `<List>` virtualization.
 */
export function resolveCrossRowSelection(
  rows: readonly TimelineRow[],
  ctx: StreamSelectionRowContext,
  endpoints: SelectionEndpoints | null,
  fallbackRawText: string,
): ResolvedSelection {
  if (!endpoints) {
    return { text: fallbackRawText, backward: false, spansMultipleRows: false };
  }

  const anchorIdx = rows.findIndex((r) => r.id === endpoints.anchor.key);
  const focusIdx = rows.findIndex((r) => r.id === endpoints.focus.key);
  if (anchorIdx < 0 || focusIdx < 0) {
    return { text: fallbackRawText, backward: false, spansMultipleRows: false };
  }

  const backward =
    focusIdx < anchorIdx ||
    (focusIdx === anchorIdx && endpoints.focus.offset < endpoints.anchor.offset);

  const startIdx = backward ? focusIdx : anchorIdx;
  const endIdx = backward ? anchorIdx : focusIdx;
  const startOffset = backward ? endpoints.focus.offset : endpoints.anchor.offset;
  const endOffset = backward ? endpoints.anchor.offset : endpoints.focus.offset;

  if (startIdx === endIdx) {
    const row = rows[startIdx]!;
    const sliced = sliceRowCopyText(row, ctx, startOffset, endOffset, false);
    // If NSH reported non-empty text inside one row but our segment offsets missed (e.g. a
    // custom block or inline copyText), preserve NSH's exact selected text instead of dropping it.
    const text = sliced || fallbackRawText;
    return { text, backward, spansMultipleRows: false };
  }

  const parts: string[] = [];

  for (let i = startIdx; i <= endIdx; i++) {
    const row = rows[i]!;
    let piece = "";
    if (i === startIdx) {
      piece = sliceRowCopyText(row, ctx, startOffset, Number.MAX_SAFE_INTEGER, true);
    } else if (i === endIdx) {
      piece = sliceRowCopyText(row, ctx, 0, endOffset, true);
    } else {
      piece = extractRowCopyText(row, ctx);
    }
    if (piece.trim().length > 0) {
      parts.push(piece);
    }
  }

  return {
    text: parts.join("\n\n") || fallbackRawText,
    backward,
    spansMultipleRows: true,
  };
}

// ============================================================================
// Reactive Stream Selection Controller & Context
// ============================================================================

export interface StreamSelectionBarState {
  readonly text: string;
  readonly bounds?: Bounds;
  readonly pageBounds?: Bounds;
  readonly anchorRef?: ViewRef;
  readonly backward: boolean;
}

/**
 * Checks whether two `TimelineRow` wrappers represent the exact same underlying items.
 * Used to avoid re-rendering unchanged rows (and disturbing selections) when another row streams.
 */
export function sameTimelineRow(a: TimelineRow | undefined, b: TimelineRow | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id || a.kind !== b.kind) return false;
  if (a.kind === "item" && b.kind === "item") {
    return a.item === b.item;
  }
  if (a.kind === "work_group" && b.kind === "work_group") {
    if (
      a.closedByFollowingItem !== b.closedByFollowingItem ||
      a.items.length !== b.items.length
    ) {
      return false;
    }
    for (let i = 0; i < a.items.length; i++) {
      if (a.items[i] !== b.items[i]) return false;
    }
    return true;
  }
  return false;
}

/**
 * Builds a `ReadonlyListSource<string>` of row keys whose identity only changes when row keys are
 * inserted, removed, or reordered — never when an existing row streams new tokens in place.
 * When keys do change (append or prepend), `spliceFrom` reports the minimal `[at, removed, inserted]`
 * range so `<List>` keeps existing mounted cells and active selections intact.
 */
export function createStableRowKeySource(
  rows: () => readonly TimelineRow[],
): () => ReadonlyListSource<string> {
  interface KeySnapshot extends ReadonlyListSource<string> {
    readonly keys: readonly string[];
  }

  const makeSnapshot = (keys: readonly string[]): KeySnapshot => ({
    keys,
    length: keys.length,
    at: (index) => keys[index]!,
    spliceFrom(previous) {
      const prevLen = previous.length;
      if (prevLen === 0) return undefined;
      const prevAt = (i: number) =>
        Array.isArray(previous) ? (previous[i] as string) : (previous as ReadonlyListSource<string>).at(i);

      let prefix = 0;
      const minLen = Math.min(prevLen, keys.length);
      while (prefix < minLen && prevAt(prefix) === keys[prefix]) {
        prefix++;
      }

      let suffix = 0;
      const maxSuffix = minLen - prefix;
      while (
        suffix < maxSuffix &&
        prevAt(prevLen - 1 - suffix) === keys[keys.length - 1 - suffix]
      ) {
        suffix++;
      }

      const removed = prevLen - prefix - suffix;
      const inserted = keys.length - prefix - suffix;
      if (removed === 0 && inserted === 0) return [prefix, 0, 0];
      // If everything changed, let List replace the snapshot cleanly.
      if (prefix === 0 && suffix === 0 && removed === prevLen) return undefined;
      return [prefix, removed, inserted];
    },
  });

  return computed<KeySnapshot>((previous) => {
    const list = rows();
    if (previous && previous.keys.length === list.length) {
      let identical = true;
      for (let i = 0; i < list.length; i++) {
        if (previous.keys[i] !== list[i]!.id) {
          identical = false;
          break;
        }
      }
      if (identical) return previous;
    }
    return makeSnapshot(list.map((r) => r.id));
  });
}

export interface StreamSelectionController {
  /** Stable spliceable row-key list source for `<List each={...}>` that survives streaming updates. */
  readonly rowKeys: () => ReadonlyListSource<string>;
  /** Looks up the latest `TimelineRow` for a key (or `undefined` if removed). */
  readonly rowById: (id: string) => TimelineRow | undefined;
  /** Per-cell memoized accessor that only notifies when that specific row's items change. */
  readonly watchRow: (id: () => string) => () => TimelineRow;
  /** Attach to the outer `<View selectable>` ref. */
  readonly setContainerRef: (node: ViewRef | undefined) => void;
  /** Attach to each rendered row wrapper so platforms without `pageBounds` can anchor to the focus row. */
  readonly setRowRef: (rowId: string, node: ViewRef | undefined) => void;
  /** Record pointer position in root coordinates for platforms that omit selection `pageBounds`. */
  readonly recordPointerPosition: (pos: Point) => void;
  /** Wire to the outer `<View selectable>` `onSelectionChange`. */
  readonly handleSelectionChange: (event: StreamSelectionChangeEvent) => void;
  /** Resolved full Markdown copy text across all selected rows (mounted and unmounted). */
  readonly selectedText: () => string;
  /** Whether a non-empty selection currently exists. */
  readonly hasSelection: () => boolean;
  /** True while dragging OR while a selection exists (pauses streaming auto-follow). */
  readonly isActive: () => boolean;
  /** True while a pointer or handle drag is actively extending a selection. */
  readonly isDragging: () => boolean;
  /** True when the current selection touches `rowId` (anchor, focus, or spanned between them). */
  readonly isRowSelected: (rowId: string) => boolean;
  /** Non-null when the floating Quote/Copy bar should be shown at the selection end. */
  readonly barState: () => StreamSelectionBarState | null;
  /** Copies the full resolved selection text to the system clipboard. */
  readonly copy: (showToast?: boolean) => Promise<string>;
  /** Quotes the full resolved selection text into the agent's composer. */
  readonly quote: (overrideText?: string) => boolean;
  /** Clears the native selection and hides the floating bar. */
  readonly clear: () => void;
  /** Hides the floating bar without clearing selection (preserves Shift+click extension). */
  readonly dismissBar: () => void;
}

export const StreamSelectionContext = context<StreamSelectionController | null>(null);

export interface CreateStreamSelectionOptions {
  readonly rows: () => readonly TimelineRow[];
  readonly rowContext: () => StreamSelectionRowContext;
  readonly onAddQuote: (attachment: NonNullable<ReturnType<typeof buildQuoteAttachment>>) => void;
}

export function createStreamSelectionController(
  options: CreateStreamSelectionOptions,
): StreamSelectionController {
  let containerRef: ViewRef | undefined;
  const rowRefs = new Map<string, ViewRef>();
  const rawTextSig = signal("");
  const endpointsSig = signal<SelectionEndpoints | null>(null);
  const boundsSig = signal<Bounds | null>(null);
  const pageBoundsSig = signal<Bounds | null>(null);
  const pointerPosSig = signal<Point | null>(null);
  const draggingSig = signal(false);
  const barDismissedSig = signal(false);

  const rowKeys = createStableRowKeySource(options.rows);
  const rowMap = computed(() => {
    const map = new Map<string, TimelineRow>();
    for (const row of options.rows()) map.set(row.id, row);
    return map;
  });

  const rowById = (id: string) => rowMap().get(id);

  const watchRow = (id: () => string) => {
    let last: TimelineRow | undefined;
    return computed(
      () => {
        const found = rowMap().get(id());
        if (found) last = found;
        return last!;
      },
      { equals: sameTimelineRow },
    );
  };

  const resolved = computed<ResolvedSelection>(() =>
    resolveCrossRowSelection(
      options.rows(),
      options.rowContext(),
      endpointsSig(),
      rawTextSig(),
    ),
  );

  const selectedText = computed(() => resolved().text);
  const hasSelection = computed(() => selectedText().trim().length > 0);
  const isActive = computed(() => draggingSig() || hasSelection());

  const selectedRowSpan = computed<readonly [number, number] | null>(() => {
    const ep = endpointsSig();
    if (!ep) return null;
    const list = options.rows();
    const a = list.findIndex((r) => r.id === ep.anchor.key);
    const b = list.findIndex((r) => r.id === ep.focus.key);
    if (a < 0 || b < 0) return null;
    return a <= b ? [a, b] : [b, a];
  });

  function isRowSelected(rowId: string): boolean {
    const ep = endpointsSig();
    if (!ep) return false;
    if (ep.anchor.key === rowId || ep.focus.key === rowId) return true;
    const span = selectedRowSpan();
    if (!span) return false;
    const idx = options.rows().findIndex((r) => r.id === rowId);
    return idx >= span[0] && idx <= span[1];
  }

  const barState = computed<StreamSelectionBarState | null>(() => {
    if (draggingSig() || barDismissedSig() || !hasSelection()) return null;
    const bounds = boundsSig();
    const pageBounds = pageBoundsSig();
    if (bounds || pageBounds) {
      return {
        text: selectedText(),
        bounds: bounds ?? pageBounds!,
        pageBounds: pageBounds ?? undefined,
        backward: resolved().backward,
      };
    }
    // Platforms that omit `bounds`/`pageBounds` (e.g. Linux desktop) still report `anchor`/`focus`
    // and mouse coordinates; anchor the floating bar at the pointer end point or the focus row.
    const pointer = pointerPosSig();
    if (pointer) {
      const fallback: Bounds = {
        origin: { x: pointer.x, y: Math.max(0, pointer.y - 10) },
        size: { width: 1, height: 22 },
      };
      return {
        text: selectedText(),
        bounds: fallback,
        pageBounds: fallback,
        backward: resolved().backward,
      };
    }
    const ep = endpointsSig();
    const fallbackRef = (ep ? rowRefs.get(ep.focus.key) : undefined) ?? containerRef;
    if (!fallbackRef) return null;
    return {
      text: selectedText(),
      anchorRef: fallbackRef,
      backward: resolved().backward,
    };
  });

  function clear() {
    containerRef?.clearSelection();
    batch(() => {
      rawTextSig.set("");
      endpointsSig.set(null);
      boundsSig.set(null);
      pageBoundsSig.set(null);
      draggingSig.set(false);
      barDismissedSig.set(false);
    });
  }

  function dismissBar() {
    barDismissedSig.set(true);
  }

  function handleSelectionChange(event: StreamSelectionChangeEvent) {
    const nextEndpoints =
      event.anchor && event.focus
        ? { anchor: event.anchor, focus: event.focus }
        : null;
    const isEmpty =
      event.text.length === 0 &&
      (!nextEndpoints ||
        (nextEndpoints.anchor.key === nextEndpoints.focus.key &&
          nextEndpoints.anchor.offset === nextEndpoints.focus.offset));

    batch(() => {
      if (isEmpty && !event.dragging) {
        rawTextSig.set("");
        endpointsSig.set(null);
        boundsSig.set(null);
        pageBoundsSig.set(null);
        draggingSig.set(false);
        barDismissedSig.set(false);
        return;
      }
      rawTextSig.set(event.text);
      endpointsSig.set(nextEndpoints);
      boundsSig.set(event.bounds ?? null);
      pageBoundsSig.set(event.pageBounds ?? null);
      draggingSig.set(event.dragging);
      if (!event.dragging) {
        barDismissedSig.set(false);
      }
    });
  }

  async function copy(showToast = false): Promise<string> {
    const text = selectedText();
    if (!text) return "";
    await Clipboard.writeText(text);
    if (showToast) toast.success("Copied selection");
    return text;
  }

  function quote(overrideText?: string): boolean {
    const text = (overrideText ?? selectedText()).trim();
    if (!text) {
      toast.error("Nothing selected to quote");
      return false;
    }
    if (!fitsInQuote(text)) {
      toast.error("Selection is too long to quote");
      return false;
    }
    const attachment = buildQuoteAttachment(text, text);
    if (!attachment) {
      toast.error("Nothing selected to quote");
      return false;
    }
    options.onAddQuote(attachment);
    toast.success("Added quote to prompt");
    clear();
    return true;
  }

  // Override native copy while a conversation selection is active so Mod+C copies the full
  // Markdown text across all selected rows — including rows unmounted by `<List>` virtualization.
  effect(() => {
    if (!hasSelection()) return;
    return keymap.bind(
      "mod+c",
      () => {
        void copy(false);
      },
      { when: "notEditing" },
    );
  });

  return {
    rowKeys,
    rowById,
    watchRow,
    setContainerRef: (node) => {
      containerRef = node;
    },
    setRowRef: (rowId, node) => {
      if (node) rowRefs.set(rowId, node);
      else rowRefs.delete(rowId);
    },
    recordPointerPosition: (pos) => {
      pointerPosSig.set(pos);
    },
    handleSelectionChange,
    selectedText,
    hasSelection,
    isActive,
    isDragging: () => draggingSig(),
    isRowSelected,
    barState,
    copy,
    quote,
    clear,
    dismissBar,
  };
}

import { colorScheme, computed, Image, Scroll, signal, Text, View, WebView } from "nsh";

import { AitStoreContext, type FileConflictState } from "@/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DiffView,
  frontMatterTableStyles,
  ImageViewer,
  TextView,
} from "@/ui";

export interface FrontMatterRow {
  readonly key: string;
  readonly value: string;
}

const FRONT_MATTER_PATTERN = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Lightweight YAML frontmatter extractor for Markdown preview tables. */
export function parseMarkdownFrontMatter(source: string): {
  readonly frontMatter: readonly FrontMatterRow[];
  readonly body: string;
} {
  const match = FRONT_MATTER_PATTERN.exec(source);
  if (!match) return { frontMatter: [], body: source };
  const rows: FrontMatterRow[] = [];
  let current: { key: string; items: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    rows.push({ key: current.key, value: current.items.join(", ") });
    current = null;
  };
  for (const rawLine of match[1]!.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (current && /^\s+-\s+(.+)$/.test(rawLine)) {
      const itemMatch = /^\s+-\s+(.+)$/.exec(rawLine);
      if (itemMatch) current.items.push(stripQuotes(itemMatch[1]!.trim()));
      continue;
    }
    flush();
    const kv = /^([A-Za-z0-9_.-]+)[ \t]*:[ \t]*(.*)$/.exec(rawLine);
    if (!kv) return { frontMatter: [], body: source };
    const key = kv[1]!;
    const rawVal = kv[2]!.trim();
    if (!rawVal) {
      current = { key, items: [] };
    } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      const items = rawVal
        .slice(1, -1)
        .split(",")
        .map((s) => stripQuotes(s.trim()))
        .filter(Boolean);
      rows.push({ key, value: items.join(", ") });
    } else {
      rows.push({ key, value: stripQuotes(rawVal) });
    }
  }
  flush();
  return { frontMatter: rows, body: source.slice(match[0].length) };
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/** Builds a unified diff patch comparing disk content (old) to local edits (new). */
export function buildConflictPatch(path: string, diskText: string, localText: string): string {
  const oldLines = diskText.length === 0 ? [] : diskText.split("\n");
  const newLines = localText.length === 0 ? [] : localText.split("\n");

  const header = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  const ops: { readonly kind: " " | "-" | "+"; readonly line: string }[] = [];

  if (oldLines.length * newLines.length <= 250_000) {
    const m = oldLines.length;
    const n = newLines.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (oldLines[i] === newLines[j]) {
          dp[i * (n + 1) + j] = dp[(i + 1) * (n + 1) + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * (n + 1) + j]!;
          const right = dp[i * (n + 1) + (j + 1)]!;
          dp[i * (n + 1) + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        ops.push({ kind: " ", line: oldLines[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * (n + 1) + j]! >= dp[i * (n + 1) + (j + 1)]!) {
        ops.push({ kind: "-", line: oldLines[i]! });
        i++;
      } else {
        ops.push({ kind: "+", line: newLines[j]! });
        j++;
      }
    }
    while (i < m) ops.push({ kind: "-", line: oldLines[i++]! });
    while (j < n) ops.push({ kind: "+", line: newLines[j++]! });
  } else {
    for (const line of oldLines) ops.push({ kind: "-", line });
    for (const line of newLines) ops.push({ kind: "+", line });
  }

  const oldStart = oldLines.length === 0 ? 0 : 1;
  const newStart = newLines.length === 0 ? 0 : 1;
  header.push(`@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`);
  for (const op of ops) header.push(`${op.kind}${op.line}`);
  return header.join("\n");
}

export function MarkdownPreview(props: { markdown: string }) {
  const store = AitStoreContext();
  const parsed = computed(() => parseMarkdownFrontMatter(props.markdown));
  const fmStyles = computed(() => {
    const settings = store.settings();
    return frontMatterTableStyles({
      bodyFontSize: settings.bodyFontSize,
      uiFontSize: settings.uiFontSize,
      dark: colorScheme() === "dark",
    });
  });
  return (
    <Scroll class="min-h-0 flex-1" contentClass="px-6 py-5">
      <View class="w-full max-w-[760px] self-center gap-4">
        <If when={parsed().frontMatter.length > 0}>
          <View testID="markdown-frontmatter-table" style={fmStyles().container}>
            <Each of={parsed().frontMatter} key={(row) => row.key}>
              {(row, index) => (
                <View style={fmStyles().row(index())}>
                  <Text style={fmStyles().keyText}>
                    {row().key}
                  </Text>
                  <Text style={fmStyles().valueText}>
                    {row().value}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
        <TextView markdown={parsed().body} selectable links="open" />
      </View>
    </Scroll>
  );
}

/** Untrusted workspace HTML: no scripts, no stored state. */
export function HtmlPreview(props: { html: string }) {
  return <WebView class="min-h-0 flex-1" html={props.html} javaScriptEnabled={false} incognito />;
}

export function PdfPreview(props: { src: string }) {
  return <WebView class="min-h-0 flex-1" src={props.src} javaScriptEnabled={false} incognito />;
}

export function ImagePreview(props: { src: string; name: string }) {
  const zoomed = signal(false);
  return (
    <View class="min-h-0 flex-1 items-center justify-center p-6">
      <View
        role="button"
        accessibilityLabel={`Zoom ${props.name}`}
        onPress={() => zoomed.set(true)}
        class="h-full w-full"
      >
        <Image src={props.src} class="h-full w-full" style={{ objectFit: "contain" }} />
      </View>
      <ImageViewer image={zoomed() ? { src: props.src, alt: props.name } : null} onClose={() => zoomed.set(false)} />
    </View>
  );
}

export function UnavailablePreview(props: { title: string; detail?: string }) {
  return (
    <View class="min-h-0 flex-1 items-center justify-center gap-1 p-6">
      <Text class="text-sm text-foreground">{props.title}</Text>
      <If when={props.detail}>
        <Text class="text-center text-xs text-muted-foreground">{props.detail}</Text>
      </If>
    </View>
  );
}

const CONFLICT_TITLE: Record<Exclude<FileConflictState, "none">, string> = {
  external_modified: "Changed on disk",
  deleted: "File deleted on disk",
  save_error: "Save failed",
};

const CONFLICT_DESC: Record<Exclude<FileConflictState, "none">, string> = {
  external_modified: "The local buffer was preserved. Choose which version to keep.",
  deleted: "The open copy is preserved.",
  save_error: "",
};

export function FileConflictAlert(props: {
  state: FileConflictState;
  detail: string;
  canViewDiff?: boolean;
  onViewDiff?: () => void;
  onReload: () => void;
  onOverwrite: () => void;
  onRetry: () => void;
}) {
  return (
    <If when={props.state !== "none"}>
      <View role="alert" class="flex-row flex-wrap items-center gap-2 bg-muted px-3 py-2">
        <View class="size-1.5 rounded-full bg-warning" />
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-sm font-medium text-foreground">
            {props.state === "none" ? "" : CONFLICT_TITLE[props.state]}
          </Text>
          <If when={props.state !== "none" && (props.state === "save_error" ? props.detail : CONFLICT_DESC[props.state])}>
            <Text class="text-xs text-muted-foreground">
              {props.state === "none"
                ? ""
                : props.state === "save_error"
                  ? props.detail
                  : CONFLICT_DESC[props.state]}
            </Text>
          </If>
        </View>
        <If when={props.state === "external_modified"}>
          <View class="flex-row items-center gap-1.5">
            <If when={props.canViewDiff && props.onViewDiff}>
              <Button size="sm" variant="ghost" onPress={() => props.onViewDiff?.()}>
                View diff
              </Button>
            </If>
            <Button size="sm" variant="outline" onPress={props.onReload}>
              Reload
            </Button>
            <Button size="sm" variant="secondary" onPress={props.onOverwrite}>
              Keep mine
            </Button>
          </View>
        </If>
        <If when={props.state === "save_error"}>
          <Button size="sm" variant="secondary" onPress={props.onRetry}>
            Retry
          </Button>
        </If>
      </View>
    </If>
  );
}

export function ConflictDiffDialog(props: {
  open: boolean;
  path: string;
  diskContent: string;
  localContent: string;
  fontFamily?: string;
  fontSize: number;
  onOpenChange: (open: boolean) => void;
  onReload: () => void;
  onKeepMine: () => void;
}) {
  const patch = computed(() =>
    props.open ? buildConflictPatch(props.path, props.diskContent, props.localContent) : "",
  );
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent width={760}>
        <DialogHeader>
          <DialogTitle>{`Conflict in ${props.path}`}</DialogTitle>
        </DialogHeader>
        <View class="gap-2">
          <Text class="text-xs text-muted-foreground">
            Comparing version on disk (−) with your unsaved changes (+).
          </Text>
          <View class="h-96 overflow-hidden rounded-lg border border-border">
            <DiffView
              patch={patch()}
              layout="unified"
              fontFamily={props.fontFamily}
              fontSize={props.fontSize}
              lineHeight={Math.round(props.fontSize * 1.5)}
              class="min-h-0 flex-1"
            />
          </View>
        </View>
        <DialogFooter>
          <Button variant="ghost" onPress={() => props.onOpenChange(false)}>
            Close
          </Button>
          <Button
            variant="outline"
            onPress={() => {
              props.onOpenChange(false);
              props.onReload();
            }}
          >
            Reload
          </Button>
          <Button
            onPress={() => {
              props.onOpenChange(false);
              props.onKeepMine();
            }}
          >
            Keep mine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

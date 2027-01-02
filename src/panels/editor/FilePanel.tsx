import { cleanup, computed, effect, type JSX, keymap, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import { effectiveMonoFontFamily } from "@/theme";
import {
  baseName,
  bumpDiffRevision,
  dirName,
  fileKindOf,
  formatBytes,
  formatPanelError,
  FileWatchPortContext,
  isReadOnly,
  languageLabel,
  SearchIcon,
  ToolAction,
} from "@/panels/files";
import {
  Button,
  Editor,
  EditorFindBar,
  type EditorRef,
  type EditorSearch,
  type EditorSearchResult,
  ReadingCanvas,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  tooltipBubble,
} from "@/ui";

import { createFileDocument, type UnsavedBuffer } from "./document";
import {
  ConflictDiffDialog,
  FileConflictAlert,
  HtmlPreview,
  ImagePreview,
  MarkdownPreview,
  PdfPreview,
  UnavailablePreview,
} from "./FilePreviews";

const EXTERNAL_CHECK_MS = 5000;

export interface FileEditorProps {
  readonly workspaceId: string;
  /** Workspace-relative, or absolute for files the host keeps outside the checkout. */
  readonly path: string;
  /** 1-based line to open at. */
  readonly lineStart?: number;
  readonly lineEnd?: number;
  /** Initial view when previewable (defaults to preview for non-empty files without lineStart). */
  readonly defaultView?: "source" | "preview";
  /** Shown in the toolbar alongside file metadata. */
  readonly title?: JSX.Element;
}

// Outlives the editors: text that could not be written when its editor closed.
const unsaved = new Map<string, UnsavedBuffer>();

/**
 * Editor, previews, find and autosave for one file. `workspaceId` and `path` are read once:
 * remount it to show another file.
 */
export function FileEditor(props: FileEditorProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const fileWatch = FileWatchPortContext();
  const { workspaceId, path } = props;
  const stashKey = `${workspaceId}\n${path}`;
  const name = baseName(path);
  const kind = fileKindOf(path);
  const isSvg = name.toLowerCase().endsWith(".svg");
  const previewable = kind === "markdown" || kind === "html" || isSvg;

  const readOnly = computed(() => isReadOnly(store, workspaceId, "fs.file.write.request"));

  const doc = createFileDocument({
    read: () => daemon.readFile(workspaceId, path),
    write: (content, revision) => daemon.writeFile(workspaceId, path, content, revision),
    exists: async () => {
      try {
        const entries = await daemon.listDirectory(workspaceId, dirName(path));
        return entries.some((entry) => entry.name === name);
      } catch {
        return undefined;
      }
    },
    onSaved: () => bumpDiffRevision(workspaceId),
    create: () => daemon.createFileOrDir(workspaceId, path, false),
    stash: {
      get: () => unsaved.get(stashKey),
      put: (buffer) => unsaved.set(stashKey, buffer),
      clear: () => unsaved.delete(stashKey),
    },
    onUnsaved: () =>
      void AlertDialog.show({
        title: `${path} is not saved`,
        description: "Your text is kept until Ait quits. Open the file again to save it.",
        actions: [{ id: "ok", label: "OK" }],
      }),
  });

  const view = signal<"source" | "preview">("source");
  const wrap = signal(kind === "markdown");
  const editor = signal<EditorRef | undefined>(undefined);
  const caret = signal({ line: 0, column: 0 });
  const findOpen = signal(false);
  const search = signal<EditorSearch>({ query: "" });
  const result = signal<EditorSearchResult | null>(null);
  const focused = signal(false);
  const diffOpen = signal(false);

  void doc.load().then(() => {
    if (!previewable) return;
    if (props.defaultView) {
      view.set(props.defaultView);
    } else if (props.lineStart === undefined && doc.content().trim()) {
      view.set("preview");
    }
  });
  effect(() => {
    const ws = store.workspaces().find((item) => item.id === workspaceId);
    if (!fileWatch || !ws) return;
    return fileWatch.watchFile(
      ws.serverId,
      ws.path,
      path,
      () => void doc.checkExternal(),
      () => void doc.checkExternal(),
    );
  });
  const poll = setInterval(() => void doc.checkExternal(), EXTERNAL_CHECK_MS);
  cleanup(() => {
    clearInterval(poll);
    doc.dispose();
  });

  const lineCount = computed(() => doc.content().split("\n").length);
  const editing = () => doc.phase() === "ready" && !doc.info().binary && view() === "source" && (kind !== "image" || isSvg);

  const openFind = () => {
    if (!editing()) view.set("source");
    findOpen.set(true);
  };
  const closeFind = () => {
    findOpen.set(false);
    result.set(null);
    editor()?.focus();
  };

  effect(() => {
    if (!focused()) return;
    return keymap.bind(
      { "mod+s": () => void doc.save(), "mod+f": openFind },
      { when: "always", forFocus: true, overFocused: true },
    );
  });
  effect(() => {
    if (!focused() || !findOpen()) return;
    return keymap.bind("escape", closeFind, { when: "always", forFocus: true, overFocused: true });
  });

  const attach = (node: EditorRef) => {
    editor.set(node);
    const start = props.lineStart;
    if (start === undefined) return;
    node.goToLine(start - 1);
    node.setSelections([
      { anchor: { line: start - 1, column: 0 }, head: { line: props.lineEnd ?? start, column: 0 } },
    ]);
  };

  const imageSource = () => {
    const file = doc.info();
    if (file.binary) return `data:${file.mimeType ?? "image/png"};base64,${doc.content()}`;
    return isSvg ? `data:image/svg+xml,${encodeURIComponent(doc.content())}` : "";
  };

  const pdfSource = () => {
    const file = doc.info();
    if (kind !== "pdf" || !file.binary || !doc.content()) return "";
    return `data:${file.mimeType ?? "application/pdf"};base64,${doc.content()}`;
  };

  const confirmReload = async () => {
    if (doc.dirty()) {
      const answer = await AlertDialog.show({
        title: "Reload from disk?",
        description: "Your local changes will be lost.",
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "reload", label: "Reload", role: "destructive" },
        ],
      });
      if (answer.action !== "reload") return;
    }
    await doc.load();
  };

  const Body = () => (
    <If
      when={doc.phase() === "ready"}
      else={
        <View class="min-h-0 flex-1 items-center justify-center gap-2 p-6">
          <If when={doc.phase() === "failed"} else={<Spinner tint={token("muted-foreground")} />}>
            {() => {
              const err = () => formatPanelError(doc.problem());
              return (
                <View
                  tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
                  class="flex-row items-center gap-1.5"
                >
                  <If when={err().isConnectionIssue}>
                    <Spinner diameter={12} tint={token("muted-foreground")} />
                  </If>
                  <Text class="text-center text-sm text-muted-foreground">{err().summary}</Text>
                </View>
              );
            }}
            <Button size="sm" variant="ghost" onPress={() => void doc.load()}>
              Retry
            </Button>
          </If>
        </View>
      }
    >
      <If
        when={editing()}
        else={
          <If
            when={(kind === "image" || isSvg) && imageSource()}
            else={
              <If
                when={kind === "markdown" && !doc.info().binary}
                else={
                  <If
                    when={kind === "html" && !doc.info().binary}
                    else={
                      <If
                        when={pdfSource()}
                        else={
                          <UnavailablePreview
                            title="Preview unavailable"
                            detail={`${languageLabel(path)} · ${formatBytes(doc.content().length)}`}
                          />
                        }
                      >
                        <PdfPreview src={pdfSource()} />
                      </If>
                    }
                  >
                    <HtmlPreview html={doc.content()} />
                  </If>
                }
              >
                <MarkdownPreview markdown={doc.content()} />
              </If>
            }
          >
            <ImagePreview src={imageSource()} name={name} />
          </If>
        }
      >
        <Editor
          ref={attach}
          value={doc.content()}
          onValueChange={(value) => doc.edit(value)}
          language={name}
          readOnly={readOnly()}
          softWrap={wrap()}
          fontFamily={effectiveMonoFontFamily()}
          fontSize={store.settings().codeFontSize}
          lineHeight={Math.round(store.settings().codeFontSize * 1.5)}
          search={findOpen() ? search() : null}
          onSearchChange={(event) => result.set(event.result)}
          onSelectionChange={(event) => {
            const primary = event.selections[event.selections.length - 1];
            if (primary) caret.set(primary.head);
          }}
          accessibilityLabel={name}
          class="min-h-0 flex-1"
          style={{ borderWidth: 0, borderRadius: 0, boxShadow: "none" }}
        />
      </If>
    </If>
  );

  return (
    <ReadingCanvas
      class="min-h-0 flex-1 flex-col"
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
    >
      <View class="min-h-11 flex-row items-center gap-3 px-3 py-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          {props.title}
          <If when={doc.phase() === "ready"}>
            <Text class="text-xs text-muted-foreground">{formatBytes(doc.content().length)}</Text>
            <If when={!doc.info().binary}>
              <Text class="text-xs text-muted-foreground">{`${lineCount()} lines`}</Text>
            </If>
            <If when={readOnly()}>
              <Text class="text-xs text-muted-foreground">Read-only</Text>
            </If>
          </If>
        </View>

        <View class="flex-row items-center gap-2">
          <If when={doc.saving()}>
            <View class="flex-row items-center gap-1.5">
              <Spinner size="sm" tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">Saving...</Text>
            </View>
          </If>
          <If when={!doc.saving() && doc.conflict() === "save_error"}>
            <Text class="text-xs text-destructive">Save failed</Text>
          </If>
          <If when={!doc.saving() && doc.conflict() !== "save_error" && doc.dirty()}>
            <View accessibilityLabel="Unsaved changes" class="size-1.5 rounded-full bg-warning" />
          </If>
          <If when={editing()}>
            <Text class="text-xs text-muted-foreground">{`Ln ${caret().line + 1}, Col ${caret().column + 1}`}</Text>
            <ToolAction icon={SearchIcon} label="Find and replace" active={findOpen()} onPress={openFind} />
          </If>
          <If when={previewable}>
            <SegmentedControl
              size="sm"
              accessibilityLabel="View"
              value={view()}
              onValueChange={(value) => view.set(value === "preview" ? "preview" : "source")}
            >
              <SegmentedControlItem value="preview">Preview</SegmentedControlItem>
              <SegmentedControlItem value="source">Source</SegmentedControlItem>
            </SegmentedControl>
          </If>
        </View>
      </View>

      <FileConflictAlert
        state={doc.conflict()}
        detail={doc.problem()}
        canViewDiff={doc.diskContent() != null}
        onViewDiff={() => diffOpen.set(true)}
        onReload={() => void confirmReload()}
        onOverwrite={() => void doc.save(true)}
        onRetry={() => void doc.save()}
      />

      <View class="relative min-h-0 flex-1 flex-col">
        <Body />
        <If when={findOpen() && editing()}>
          <EditorFindBar
            class="absolute top-2 right-3 left-3 max-w-[420px] self-end"
            editor={editor()}
            search={search()}
            onSearchChange={(next) => search.set(next)}
            result={result()}
            onClose={closeFind}
          />
        </If>
      </View>

      <ConflictDiffDialog
        open={diffOpen() && doc.diskContent() != null}
        path={path}
        diskContent={doc.diskContent() ?? ""}
        localContent={doc.content()}
        fontFamily={effectiveMonoFontFamily()}
        fontSize={store.settings().codeFontSize}
        onOpenChange={(open) => diffOpen.set(open)}
        onReload={() => void confirmReload()}
        onKeepMine={() => void doc.save(true)}
      />
    </ReadingCanvas>
  );
}

export function FilePanel(props: { ctx: PanelRenderContext }) {
  const target = props.ctx.target;
  if (target.kind !== "file") return <UnavailablePreview title="No file selected" />;
  return (
    <FileEditor
      workspaceId={props.ctx.workspaceId}
      path={target.path}
      lineStart={target.lineStart}
      lineEnd={target.lineEnd}
    />
  );
}

export const filePanelRegistration: PanelRegistration<"file"> = {
  kind: "file",
  allowedZones: ["center", "right", "bottom"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: (ctx) => (ctx.target.kind === "file" ? baseName(ctx.target.path) : "File"),
  render: (ctx) => <FilePanel ctx={ctx} />,
};

import { cleanup, computed, effect, type JSX, keymap, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import { desktopLine } from "@/theme";
import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import {
  baseName,
  bumpDiffRevision,
  CodeIcon,
  dirName,
  EyeIcon,
  fileKindOf,
  formatBytes,
  FileWatchPortContext,
  isReadOnly,
  languageLabel,
  SaveIcon,
  SearchIcon,
  ToolAction,
  WrapIcon,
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
} from "@/ui";

import { createFileDocument, type UnsavedBuffer } from "./document";
import { FileConflictAlert, HtmlPreview, ImagePreview, MarkdownPreview, UnavailablePreview } from "./FilePreviews";

const EXTERNAL_CHECK_MS = 5000;

export interface FileEditorProps {
  readonly workspaceId: string;
  /** Workspace-relative, or absolute for files the host keeps outside the checkout. */
  readonly path: string;
  /** 1-based line to open at. */
  readonly lineStart?: number;
  readonly lineEnd?: number;
  /** Shown in the toolbar in place of the path. */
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

  void doc.load().then(() => {
    if (previewable && props.lineStart === undefined && doc.content().trim()) view.set("preview");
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

  const Body = () => (
    <If
      when={doc.phase() === "ready"}
      else={
        <View class="min-h-0 flex-1 items-center justify-center gap-2 p-6">
          <If when={doc.phase() === "failed"} else={<Spinner tint={token("muted-foreground")} />}>
            <Text class="text-center text-sm text-muted-foreground">{doc.problem()}</Text>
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
                      <UnavailablePreview
                        title="No preview for this file"
                        detail={`${languageLabel(path)} · ${formatBytes(doc.content().length)}`}
                      />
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
          fontSize={store.settings().codeFontSize}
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
      <View class={`min-h-11 flex-row items-center gap-1 ${desktopLine("border-b border-border")} px-3 py-1.5`}>
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          {props.title ?? <Text class="min-w-0 truncate text-sm text-foreground">{path}</Text>}
          <If when={doc.dirty() || doc.saving()}>
            <View
              accessibilityLabel={doc.saving() ? "Saving" : "Unsaved changes"}
              class={`size-1.5 rounded-full ${doc.saving() ? "bg-muted-foreground" : "bg-warning"}`}
            />
          </If>
        </View>
        <If when={previewable}>
          <SegmentedControl
            size="sm"
            accessibilityLabel="View"
            value={view()}
            onValueChange={(value) => view.set(value === "preview" ? "preview" : "source")}
          >
            <SegmentedControlItem value="source" icon={CodeIcon} accessibilityLabel="Source" />
            <SegmentedControlItem value="preview" icon={EyeIcon} accessibilityLabel="Preview" />
          </SegmentedControl>
        </If>
        <If when={editing()}>
          <View class="flex-row items-center gap-1">
            <ToolAction icon={SearchIcon} label="Find and replace" active={findOpen()} onPress={openFind} />
            <ToolAction
              icon={WrapIcon}
              label="Wrap long lines"
              active={wrap()}
              onPress={() => wrap.update((on) => !on)}
            />
            <If when={!readOnly()}>
              <ToolAction icon={SaveIcon} label="Save" disabled={!doc.dirty()} onPress={() => void doc.save()} />
            </If>
          </View>
        </If>
      </View>

      <FileConflictAlert
        state={doc.conflict()}
        detail={doc.problem()}
        onReload={() => void doc.load()}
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

      <If when={editing()}>
        <View class={`flex-row items-center justify-end gap-3 ${desktopLine("border-t border-border")} px-3 py-1`}>
          <Text class="text-xs text-muted-foreground">{readOnly() ? "Read-only" : ""}</Text>
          <Text class="text-xs text-muted-foreground">{languageLabel(path)}</Text>
          <Text class="text-xs text-muted-foreground">{`${lineCount()} lines`}</Text>
          <Text class="text-xs text-muted-foreground">{`Ln ${caret().line + 1}, Col ${caret().column + 1}`}</Text>
        </View>
      </If>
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

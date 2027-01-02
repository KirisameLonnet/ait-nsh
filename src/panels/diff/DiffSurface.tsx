// The diff viewer every diff panel shares: toolbar, changed-files column (a sheet when narrow),
// the native `<DiffView>` and inline review comments.
import { computed, effect, horizontalSizeClass, type JSX, type Resource, signal, Text, token, View } from "nsh";
import { AlertDialog, type DiffAnnotation, type DiffViewRef } from "nsh/base";

import {
  AitStoreContext,
  DaemonClientContext,
  type DiffResult,
  type PanelRenderContext,
  type ReviewCompareContext,
  reviewCompareKey,
} from "@/contracts";
import { effectiveMonoFontFamily } from "@/theme";
import {
  bumpDiffRevision,
  CollapseIcon,
  type ComposerRecipient,
  composerTargets,
  EllipsisIcon,
  errorMessage,
  ExpandIcon,
  FolderTreeIcon,
  formatPanelError,
  PlusIcon,
  RefreshIcon,
  ToolAction,
  WhitespaceIcon,
  WrapIcon,
} from "@/panels/files";
import {
  Button,
  Columns2Icon,
  DiffView,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuToggleItem,
  MenuTrigger,
  ReadingCanvas,
  Rows2Icon,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  tooltipBubble,
} from "@/ui";

import { ChangedFilesTree } from "./ChangedFilesTree";
import { annotationLine, contextLines, locateLine, parsePatch } from "./patch";
import { type CommentAnchor, CommentCard, CommentForm, SendReviewButton } from "./ReviewComments";
import {
  diffPrefs,
  reviewEditorDraft,
  setReviewEditorDraft,
  updateDiffPrefs,
  updateReviewEditorBody,
} from "./state";

export interface DiffSurfaceProps {
  readonly ctx: PanelRenderContext;
  readonly data: Resource<DiffResult>;
  readonly emptyLabel: string;
  /** Whether files can be reverted: only for uncommitted changes of a writable workspace. */
  readonly discardable?: boolean;
  /** Disables write actions and inline review comments (used for commit and turn diffs). */
  readonly readOnly?: boolean;
  /** Controls which toolbar chrome is shown: full working diff bar, split-only toggle, or none. */
  readonly toolbarMode?: "full" | "layout-only" | "none";
  /** Comparison context; comments mount only on a diff with an equal `reviewCompareKey`. */
  readonly compare?: ReviewCompareContext;
  /** A file to scroll to; a new `seq` scrolls again. */
  readonly focus?: { readonly path: string; readonly seq?: number };
  readonly toolbarStart?: JSX.Element;
  readonly toolbarEnd?: JSX.Element;
}

let commentSequence = 0;

export async function confirmDiscard(paths: readonly string[], label: string): Promise<boolean> {
  const { action } = await AlertDialog.show({
    title: `Discard changes to ${label}?`,
    description: [
      "This reverts the working tree and cannot be undone.",
      ...(paths.length > 1 ? paths.slice(0, 20) : []),
      ...(paths.length > 20 ? [`and ${paths.length - 20} more`] : []),
    ].join("\n"),
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      { id: "discard", label: "Discard", role: "destructive" },
    ],
  });
  return action === "discard";
}

export function DiffSurface(props: DiffSurfaceProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const workspaceId = () => props.ctx.workspaceId;
  const prefs = () => diffPrefs(workspaceId());

  const width = signal(0);
  const narrow = () => horizontalSizeClass() === "compact" || (width() > 0 && width() < 640);
  const layout = () => (narrow() ? "unified" : prefs().layout);
  const showTree = signal(true);
  const sheetOpen = signal(false);
  const failure = signal("");

  let view: DiffViewRef | undefined;
  const patch = computed(() => props.data()?.patch ?? "");
  const files = computed(() => props.data()?.files ?? []);
  const parsed = computed(() => parsePatch(patch()));
  const totals = computed(() =>
    files().reduce(
      (sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
      { additions: 0, deletions: 0 },
    ),
  );

  const scrollToFile = (path: string) => {
    sheetOpen.set(false);
    view?.expandFile(path);
    view?.scrollToFile(path);
  };
  effect(() => {
    const focus = props.focus;
    if (focus && patch()) view?.scrollToFile(focus.path);
  });

  const setAllFiles = async (collapse: boolean) => {
    const target = view;
    if (!target) return;
    for (const file of await target.files()) {
      if (collapse) target.collapseFile(file.path);
      else target.expandFile(file.path);
    }
  };

  const discard = async (paths: readonly string[], label: string) => {
    failure.set("");
    try {
      if (!(await confirmDiscard(paths, label))) return;
      await daemon.discardChanges(workspaceId(), paths);
      bumpDiffRevision(workspaceId());
    } catch (error) {
      failure.set(errorMessage(error));
    }
  };

  // Review comments: editor state lives outside the component so tab switches preserve drafts.
  const currentCompare = computed<ReviewCompareContext>(
    () =>
      props.compare ?? {
        mode: "working",
        ignoreWhitespace: prefs().ignoreWhitespace,
      },
  );
  const currentCompareKey = computed(() => reviewCompareKey(currentCompare()));
  const editorKey = computed(() => `${props.ctx.serverId ?? ""}\0${workspaceId()}\0${currentCompareKey()}`);
  const activeEditor = computed(() => reviewEditorDraft(editorKey()));
  const drafts = computed(() => store.reviewCommentDrafts(workspaceId(), props.ctx.serverId));
  const matchingDrafts = computed(() =>
    drafts().filter((item) => reviewCompareKey(item.compare) === currentCompareKey()),
  );
  const recipients = computed(() => composerTargets(store, workspaceId(), props.ctx.serverId));
  const composerId = (anchor: CommentAnchor) => `composer:${anchor.side}:${anchor.path}:${anchor.number}`;
  const annotations = computed<DiffAnnotation[]>(() => {
    const list: DiffAnnotation[] = [];
    const place = (id: string, anchor: CommentAnchor) => {
      const line = annotationLine(parsed(), anchor.path, anchor.side, anchor.number);
      if (line !== undefined) list.push({ id, side: anchor.side, line });
    };
    for (const draft of matchingDrafts())
      place(draft.id, { path: draft.path, side: draft.side, number: draft.line });
    const open = activeEditor();
    if (open && open.commentId == null) place(composerId(open.anchor), open.anchor);
    return list;
  });

  const compose = (side: "old" | "new", line: number) => {
    const found = locateLine(parsed(), side, line);
    if (found) {
      setReviewEditorDraft(editorKey(), {
        commentId: null,
        anchor: { ...found, side },
        body: "",
      });
    }
  };

  const startEdit = (draft: { id: string; path: string; side: "old" | "new"; line: number; body: string }) => {
    setReviewEditorDraft(editorKey(), {
      commentId: draft.id,
      anchor: { path: draft.path, side: draft.side, number: draft.line },
      body: draft.body,
    });
  };

  const saveEditor = (body: string) => {
    const open = activeEditor();
    if (!open) return;
    const targetWorkspaceId = workspaceId();
    const targetServerId = props.ctx.serverId;
    if (open.commentId != null) {
      store.updateReviewCommentDraft(targetWorkspaceId, open.commentId, body, targetServerId);
    } else {
      commentSequence += 1;
      const id = `rc-${Date.now().toString(36)}-${commentSequence}`;
      store.addReviewCommentDraft(
        targetWorkspaceId,
        {
          id,
          serverId: targetServerId,
          path: open.anchor.path,
          line: open.anchor.number,
          side: open.anchor.side,
          body,
          contextLines: contextLines(parsed(), open.anchor.path, open.anchor.side, open.anchor.number),
          compare: currentCompare(),
          createdAt: Date.now(),
        },
        targetServerId,
      );
    }
    setReviewEditorDraft(editorKey(), null);
  };

  const removeDraft = (draftId: string) => {
    const targetWorkspaceId = workspaceId();
    const targetServerId = props.ctx.serverId;
    store.removeReviewCommentDraft(targetWorkspaceId, draftId, targetServerId);
    if (activeEditor()?.commentId === draftId) {
      setReviewEditorDraft(editorKey(), null);
    }
  };

  const sendReview = (recipient?: ComposerRecipient) => {
    const comments = drafts();
    if (comments.length === 0) return;
    const targetWorkspaceId = workspaceId();
    const targetServerId = props.ctx.serverId;
    const chosen = recipient ?? recipients()[0];
    if (!chosen) {
      failure.set("Open an agent tab in this workspace to send feedback.");
      return;
    }
    failure.set("");
    store.addComposerAttachment(
      chosen.composerKey,
      {
        id: `review-${Date.now().toString(36)}`,
        kind: "review",
        comments,
      },
      targetServerId,
    );
    store.clearReviewCommentDrafts(targetWorkspaceId, targetServerId);
    setReviewEditorDraft(editorKey(), null);
    props.ctx.openTarget(chosen.target, "center");
  };

  const Annotation = (own: { id: string }) => {
    const draft = () => matchingDrafts().find((item) => item.id === own.id);
    const editingThis = () => {
      const open = activeEditor();
      if (!open) return null;
      if (open.commentId != null) return open.commentId === own.id ? open : null;
      return composerId(open.anchor) === own.id ? open : null;
    };
    return (
      <If
        when={editingThis()}
        else={
          <If when={draft()}>
            {(found) => (
              <CommentCard
                draft={found()}
                onEdit={() => startEdit(found())}
                onRemove={() => removeDraft(own.id)}
              />
            )}
          </If>
        }
      >
        {(open) => (
          <CommentForm
            anchor={open().anchor}
            value={open().body}
            onValueChange={(value) => updateReviewEditorBody(editorKey(), value)}
            onCancel={() => setReviewEditorDraft(editorKey(), null)}
            onSubmit={saveEditor}
          />
        )}
      </If>
    );
  };

  const toolbarMode = () => props.toolbarMode ?? "full";
  const isReadOnlyDiff = () => props.readOnly === true;
  const Files = () => (
    <ChangedFilesTree
      files={files()}
      onOpen={scrollToFile}
      onDiscard={!isReadOnlyDiff() && props.discardable ? (paths, label) => void discard(paths, label) : undefined}
    />
  );

  return (
    <View class="relative min-h-0 flex-1 flex-col bg-background" onLayout={({ bounds }) => width.set(bounds.size.width)}>
      <If when={toolbarMode() === "full"}>
        <View class="min-h-11 flex-row items-center gap-1 px-2.5 py-2">
          <If when={!narrow()}>
            <ToolAction
              icon={FolderTreeIcon}
              label={showTree() ? "Hide changed files" : "Show changed files"}
              onPress={() => showTree.update((shown) => !shown)}
            />
          </If>
          {props.toolbarStart}
          <View class="flex-1" />
          <If when={!narrow() && files().length > 0}>
            <View class="flex-row gap-1.5 px-1.5">
              <Text class="text-xs text-success">{`+${totals().additions}`}</Text>
              <Text class="text-xs text-destructive">{`−${totals().deletions}`}</Text>
            </View>
          </If>
          <ToolAction icon={RefreshIcon} label="Reload diff" onPress={() => props.data.refetch()} />
          <Menu>
            <MenuTrigger size="sm" variant="ghost" icon={EllipsisIcon} accessibilityLabel="View options" />
            <MenuContent>
              <MenuItem icon={CollapseIcon} onSelect={() => void setAllFiles(true)}>
                Collapse all files
              </MenuItem>
              <MenuItem icon={ExpandIcon} onSelect={() => void setAllFiles(false)}>
                Expand all files
              </MenuItem>
              <MenuSeparator />
              <If when={!narrow()}>
                <MenuToggleItem
                  icon={Columns2Icon}
                  checked={prefs().layout === "split"}
                  onSelect={() =>
                    updateDiffPrefs(workspaceId(), {
                      layout: prefs().layout === "split" ? "unified" : "split",
                    })
                  }
                >
                  Side-by-side diff
                </MenuToggleItem>
              </If>
              <MenuToggleItem
                icon={WhitespaceIcon}
                checked={prefs().ignoreWhitespace}
                onSelect={() =>
                  updateDiffPrefs(workspaceId(), { ignoreWhitespace: !prefs().ignoreWhitespace })
                }
              >
                {prefs().ignoreWhitespace ? "Show whitespace" : "Hide whitespace"}
              </MenuToggleItem>
              <MenuToggleItem
                icon={WrapIcon}
                checked={prefs().softWrap}
                onSelect={() => updateDiffPrefs(workspaceId(), { softWrap: !prefs().softWrap })}
              >
                {prefs().softWrap ? "Scroll long lines" : "Wrap long lines"}
              </MenuToggleItem>
            </MenuContent>
          </Menu>
          {props.toolbarEnd}
        </View>
      </If>
      <If when={toolbarMode() === "layout-only" && !narrow()}>
        <View class="min-h-11 flex-row items-center justify-end gap-1 px-2.5 py-2">
          <ToolAction
            icon={prefs().layout === "split" ? Rows2Icon : Columns2Icon}
            label={prefs().layout === "split" ? "Switch to unified diff" : "Switch to side-by-side diff"}
            onPress={() =>
              updateDiffPrefs(workspaceId(), {
                layout: prefs().layout === "split" ? "unified" : "split",
              })
            }
          />
        </View>
      </If>

      <If when={failure() || props.data.error()}>
        {() => {
          const err = () => formatPanelError(failure() || props.data.error());
          return (
            <View class="flex-row items-center gap-2 px-3 py-1.5">
              <View
                tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
                class="min-w-0 flex-1 flex-row items-center gap-1.5"
              >
                <If when={err().isConnectionIssue}>
                  <Spinner diameter={10} tint={token("muted-foreground")} />
                </If>
                <Text
                  class={`min-w-0 flex-1 truncate text-xs ${
                    err().isConnectionIssue ? "text-muted-foreground" : "text-destructive"
                  }`}
                >
                  {err().summary}
                </Text>
              </View>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  failure.set("");
                  props.data.refetch();
                }}
              >
                Retry
              </Button>
            </View>
          );
        }}
      </If>

      <If
        when={files().length > 0 || patch()}
        else={
          <View class="flex-1 items-center justify-center gap-2 p-6">
            <If
              when={props.data.loading()}
              else={<Text class="text-sm text-muted-foreground">{props.emptyLabel}</Text>}
            >
              <Spinner tint={token("muted-foreground")} />
            </If>
          </View>
        }
      >
        <View class="min-h-0 flex-1 flex-row">
          <If when={toolbarMode() === "full" && !narrow() && showTree()}>
            <View class="w-64 py-2 pr-2">
              <Files />
            </View>
          </If>
          <ReadingCanvas class="min-h-0 min-w-0 flex-1">
            <DiffView
              ref={(node: DiffViewRef) => {
                view = node;
                if (props.focus) node.scrollToFile(props.focus.path);
              }}
              patch={patch()}
              layout={layout()}
              ignoreWhitespace={prefs().ignoreWhitespace}
              softWrap={prefs().softWrap}
              fontFamily={effectiveMonoFontFamily()}
              fontSize={store.settings().codeFontSize}
              lineHeight={Math.round(store.settings().codeFontSize * 1.5)}
              class="min-h-0 flex-1"
              contentInset={{ bottom: !isReadOnlyDiff() && drafts().length > 0 ? 56 : 0 }}
              annotations={isReadOnlyDiff() ? undefined : annotations()}
              renderAnnotation={isReadOnlyDiff() ? undefined : (annotation) => <Annotation id={annotation.id} />}
              renderAddAnnotation={
                isReadOnlyDiff()
                  ? undefined
                  : (range) => (
                      <IconButton
                        size="sm"
                        variant="secondary"
                        icon={PlusIcon}
                        accessibilityLabel="Comment on line"
                        onPress={() => compose(range.side, range.end)}
                      />
                    )
              }
              onLineNumberPress={isReadOnlyDiff() ? undefined : (event) => compose(event.line.side, event.line.line)}
            />
          </ReadingCanvas>
        </View>
      </If>

      <If when={toolbarMode() === "full" && narrow() && files().length > 0}>
        <View class="absolute bottom-4 left-4">
          <Button size="sm" variant="secondary" onPress={() => sheetOpen.set(true)}>
            {`${files().length} ${files().length === 1 ? "file" : "files"}`}
          </Button>
          <Sheet open={sheetOpen()} onOpenChange={(open) => sheetOpen.set(open)}>
            <SheetContent side="bottom">
              <SheetHeader>
                <SheetTitle>Jump to file</SheetTitle>
              </SheetHeader>
              <View class="h-96">
                <Files />
              </View>
            </SheetContent>
          </Sheet>
        </View>
      </If>

      <If when={!isReadOnlyDiff()}>
        <SendReviewButton count={drafts().length} recipients={recipients()} onSend={sendReview} />
      </If>
    </View>
  );
}

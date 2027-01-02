import { Clipboard, computed, effect, Image, Picker, Scroll, signal, Text, token, View } from "nsh";

import type { AttachmentView } from "ait-client-core";

import type { ComposerAttachment, ForgeSearchItem } from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  CameraIcon,
  ClipboardPasteIcon,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  ExpandIcon,
  Icon,
  IconButton,
  ImageIcon,
  ImageViewer,
  type ImageViewerImage,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  MousePointer2Icon,
  PaperclipIcon,
  QuoteIcon,
  SearchInput,
  Spinner,
  tooltipBubble,
} from "@/ui";

import { attachmentSource, forgetAttachmentFile, nextComposerId, rememberAttachmentFile } from "./drafts";
import { CircleDotIcon, CloseIcon, GitPullRequestIcon, PlusIcon } from "./icons";
import { attachmentLabel, isImageName } from "./logic";

/** The largest file the composer reads. */
export const ATTACHMENT_MAX_BYTES = 256 * 1024 * 1024;

export function imageAttachment(file: File, name?: string): ComposerAttachment {
  return {
    id: nextComposerId("image"),
    kind: "image",
    name: name ?? (file.name || "image"),
    uri: URL.createObjectURL(file),
    mimeType: file.type,
    byteSize: file.size,
  };
}

export function fileAttachment(file: File): ComposerAttachment {
  if (isImageName(file.name, file.type)) return imageAttachment(file);
  const id = nextComposerId("file");
  rememberAttachmentFile(id, file);
  return { id, kind: "file", name: file.name, path: file.name, byteSize: file.size };
}

/** Frees what an attachment that will never be sent holds. Sent ones keep their URL for the stream. */
export function releaseAttachment(attachment: ComposerAttachment): void {
  forgetAttachmentFile(attachment.id);
  if (attachment.kind === "image" && attachment.uri.startsWith("blob:")) {
    URL.revokeObjectURL(attachment.uri);
  }
}

export interface AttachmentMenuProps {
  agentId: string;
  workspaceId: string;
  serverId?: string;
  /** NSH has no camera API: the item shows only when the host app supplies capture. */
  onTakePhoto?: () => Promise<File | null>;
  /** Opens the element picker; the browser panel adds the annotation to the store itself. */
  onPickBrowserElement?: () => void;
  onExpandEditor?: () => void;
  onError: (message: string) => void;
}

/** The paperclip menu. */
export function AttachmentMenu(props: AttachmentMenuProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const forgeOpen = signal(false);
  const forgeQuery = signal("");
  const forgeResults = signal<readonly ForgeSearchItem[]>([]);
  const forgeLoading = signal(false);
  const forgeError = signal("");

  let forgeTimer: ReturnType<typeof setTimeout> | undefined;
  let forgeGeneration = 0;

  effect(() => {
    const isOpen = forgeOpen();
    const query = forgeQuery();
    const wsId = props.workspaceId;
    const srvId = props.serverId;
    clearTimeout(forgeTimer);
    forgeGeneration += 1;
    const gen = forgeGeneration;
    if (!isOpen || !wsId) return;
    forgeLoading.set(true);
    forgeError.set("");
    forgeTimer = setTimeout(async () => {
      try {
        const client = srvId && srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
        const items = await client.searchForge(wsId, query.trim(), { limit: 15 });
        if (gen === forgeGeneration) {
          forgeResults.set(items);
          forgeLoading.set(false);
        }
      } catch (err) {
        if (gen === forgeGeneration) {
          forgeError.set(err instanceof Error ? err.message : String(err));
          forgeResults.set([]);
          forgeLoading.set(false);
        }
      }
    }, query.trim() ? 180 : 0);
    return () => {
      clearTimeout(forgeTimer);
      forgeGeneration += 1;
    };
  });

  // Each pick remembers its agent/draft key: the composer may switch while a system dialog is open.
  const attach = async (
    what: string,
    pick: () => Promise<readonly ComposerAttachment[]>,
  ): Promise<void> => {
    const targetKey = props.agentId;
    const srvId = props.serverId;
    try {
      for (const attachment of await pick()) store.addComposerAttachment(targetKey, attachment, srvId);
    } catch (error) {
      props.onError(`Could not attach ${what}: ${String(error)}`);
    }
  };

  const images = () =>
    attach("images", async () =>
      (await Picker.pickImages({ multiple: true })).map((picked) => imageAttachment(picked.file)),
    );

  const files = () =>
    attach("files", async () => {
      const picked = await Picker.pickFiles({ multiple: true, maxSize: ATTACHMENT_MAX_BYTES });
      const tooLarge = picked.filter((p) => p.status === "tooLarge");
      if (tooLarge.length) {
        props.onError(`Over 256 MiB, not attached: ${tooLarge.map((p) => p.name).join(", ")}`);
      }
      return picked.flatMap((p) => (p.file ? [fileAttachment(p.file)] : []));
    });

  const clipboardImage = () =>
    attach("clipboard image", async () => {
      const image = await Clipboard.readImage();
      if (!image) {
        props.onError("The clipboard holds no image");
        return [];
      }
      return [{ id: nextComposerId("image"), kind: "image", name: "Pasted image", uri: image.url }];
    });

  const quote = () =>
    attach("quote", async () => {
      const text = (await Clipboard.readText()).trim();
      if (!text) {
        props.onError("The clipboard holds no text to quote");
        return [];
      }
      return [{ id: nextComposerId("quote"), kind: "quote", sourceLabel: "Clipboard", text }];
    });

  const photo = () =>
    attach("photo", async () => {
      const file = await props.onTakePhoto?.();
      return file ? [imageAttachment(file, "Photo")] : [];
    });

  const attachForgeItem = (item: ForgeSearchItem) => {
    store.addComposerAttachment(
      props.agentId,
      {
        id: nextComposerId("forge"),
        kind: "forge_item",
        item,
      },
      props.serverId,
    );
    forgeOpen.set(false);
    forgeQuery.set("");
  };

  return (
    <>
      <Menu>
        <MenuTrigger
          variant="ghost"
          size="md"
          round
          class={isMobileLayout() ? undefined : "bg-ait-card-header hover:bg-ait-hover"}
          icon={PlusIcon}
          accessibilityLabel="Attach"
          tooltip={tooltipBubble("Attach")}
        />
        <MenuContent side="top" align="start">
          <MenuItem icon={ImageIcon} onSelect={() => void images()}>
            Add image
          </MenuItem>
          <If when={props.onTakePhoto}>
            <MenuItem icon={CameraIcon} onSelect={() => void photo()}>
              Take photo
            </MenuItem>
          </If>
          <MenuItem icon={ClipboardPasteIcon} onSelect={() => void clipboardImage()}>
            Paste image
          </MenuItem>
          <If when={props.workspaceId !== ""}>
            <MenuItem icon={GitPullRequestIcon} onSelect={() => forgeOpen.set(true)}>
              Add issue or PR
            </MenuItem>
          </If>
          <MenuItem icon={PaperclipIcon} onSelect={() => void files()}>
            Upload file
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={QuoteIcon} onSelect={() => void quote()}>
            Quote clipboard
          </MenuItem>
          <If when={props.onPickBrowserElement}>
            <MenuItem icon={MousePointer2Icon} onSelect={() => props.onPickBrowserElement?.()}>
              Browser element…
            </MenuItem>
          </If>
          <If when={props.onExpandEditor}>
            <MenuItem icon={ExpandIcon} onSelect={() => props.onExpandEditor?.()}>
              Expand editor
            </MenuItem>
          </If>
        </MenuContent>
      </Menu>

      <Dialog open={forgeOpen()} onOpenChange={(next) => forgeOpen.set(next)}>
        <DialogContent width={460}>
          <DialogHeader>
            <DialogTitle>Attach Issue or PR</DialogTitle>
          </DialogHeader>
          <View class="gap-3">
            <SearchInput
              autoFocus
              size="sm"
              placeholder="Search issues or pull requests…"
              accessibilityLabel="Search issues or pull requests"
              value={forgeQuery()}
              onValueChange={(value) => forgeQuery.set(value)}
            />
            <If when={forgeError()}>
              {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
            </If>
            <Scroll class="max-h-72">
              <If
                when={!forgeLoading()}
                else={
                  <View class="items-center py-6">
                    <Spinner size="sm" tint={token("muted-foreground")} />
                  </View>
                }
              >
                <If
                  when={forgeResults().length > 0}
                  else={
                    <Text class="px-2 py-4 text-center text-xs text-muted-foreground">
                      No matching issues or PRs
                    </Text>
                  }
                >
                  <View class="gap-1">
                    <Each of={forgeResults()} key={(item) => `${item.kind}:${item.number}`}>
                      {(item) => (
                        <View
                          role="button"
                          onPress={() => attachForgeItem(item())}
                          class="flex-row items-center gap-2.5 rounded-md px-2.5 py-2 hover:bg-ait-hover"
                        >
                          <Icon
                            icon={item().kind === "change_request" ? GitPullRequestIcon : CircleDotIcon}
                            size={14}
                            tint={token("muted-foreground")}
                          />
                          <View class="min-w-0 flex-1 gap-0.5">
                            <Text class="truncate text-sm text-foreground">
                              {`#${item().number} ${item().title}`}
                            </Text>
                            <Text class="truncate text-xs text-muted-foreground">
                              {[item().state, item().author, ...item().labels].filter(Boolean).join(" · ")}
                            </Text>
                          </View>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </If>
            </Scroll>
          </View>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface AttachmentsTrayProps {
  items: readonly AttachmentView[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}

/** Attachment chips with their upload state; images open full size. */
export function AttachmentsTray(props: AttachmentsTrayProps) {
  const viewingId = signal<string | null>(null);
  const galleryImages = computed(() => {
    const out: (ImageViewerImage & { readonly id: string })[] = [];
    for (const item of props.items) {
      const source = attachmentSource(item.id);
      if (source?.kind === "image") {
        out.push({ id: item.id, src: source.uri, alt: source.name, fileName: source.name });
      }
    }
    return out;
  });
  const viewingIndex = computed(() => {
    const id = viewingId();
    if (!id) return -1;
    return galleryImages().findIndex((img) => img.id === id);
  });

  return (
    <If when={props.items.length > 0}>
      <View class="flex-row flex-wrap gap-2 px-4 pt-2">
        <Each of={props.items} key={(a) => a.id}>
          {(item) => {
            const image = () => {
              const source = attachmentSource(item().id);
              return source?.kind === "image" ? source : null;
            };
            const label = () => {
              const source = attachmentSource(item().id);
              return source ? attachmentLabel(source) : item().label;
            };
            const status = () => {
              if (item().state === "uploading") return `${Math.round((item().progress ?? 0) * 100)}%`;
              return item().state === "failed" ? (item().error?.message ?? "Failed") : "";
            };
            return (
              <View class="max-w-[260px] flex-row items-center gap-1 rounded-lg bg-muted py-0.5 pr-0.5 pl-1.5">
                <View
                  role={image() ? "button" : undefined}
                  accessibilityLabel={image() ? `Preview ${label()}` : undefined}
                  onPress={() => {
                    if (image()) viewingId.set(item().id);
                  }}
                  class="min-w-0 shrink flex-row items-center gap-1.5"
                >
                  <If when={image()}>
                    {(current) => <Image src={current().uri} class="h-6 w-6 rounded" />}
                  </If>
                  <Text class="min-w-0 shrink truncate text-xs text-foreground">{label()}</Text>
                </View>
                <If when={status()}>
                  <Text
                    class={`min-w-0 shrink truncate text-xs ${item().state === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {status()}
                  </Text>
                </If>
                <If when={item().state === "failed"}>
                  <Button size="sm" variant="ghost" accessibilityLabel={`Retry ${label()}`} onPress={() => props.onRetry(item().id)}>
                    Retry
                  </Button>
                </If>
                <IconButton
                  size="sm"
                  icon={CloseIcon}
                  accessibilityLabel={`Remove ${label()}`}
                  onPress={() => props.onRemove(item().id)}
                />
              </View>
            );
          }}
        </Each>
        <ImageViewer
          open={viewingIndex() >= 0}
          images={galleryImages()}
          initialIndex={Math.max(0, viewingIndex())}
          onClose={() => viewingId.set(null)}
        />
      </View>
    </If>
  );
}

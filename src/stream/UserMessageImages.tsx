// Renders user-message image thumbnails (48x48, rounded-md, borderless, wrapping row) above
// bubble text, matching upstream `user-message-remote-image.tsx` / `attachment-pill.tsx`.
// Direct `data:`/`http(s):` sources and cached host images initialize synchronously with zero
// flicker across optimistic-to-echo reconciliation; host paths load via `AssistantImagePort`.

import { computed, effect, Image, signal, Text, token, untracked, View } from "nsh";

import type { ComposerAttachment } from "@/contracts";
import { Button, ImageViewer, type ImageViewerImage, Spinner } from "@/ui";

import {
  deleteCachedImageDataUri,
  getCachedImageDataUri,
  resolveAssistantImageSource,
  setCachedImageDataUri,
  toImageDataUri,
} from "./assistant-image";
import { AssistantImagePortContext } from "./image-port";

const THUMBNAIL_SIZE = 48;

export type UserImageAttachment = Extract<ComposerAttachment, { kind: "image" }>;

export interface UserMessageImagesProps {
  readonly images?: readonly UserImageAttachment[];
  readonly imageSources?: readonly string[];
  readonly serverId?: string;
  readonly workspaceRoot?: string;
}

function sourceCacheKey(serverId: string | undefined, cwd: string, path: string): string | null {
  return serverId ? `${serverId}|${cwd}|${path}` : null;
}

function shortErrorLabel(message: string | null): string {
  const raw = message?.trim();
  if (!raw) return "Image unavailable";
  if (/too large/i.test(raw)) return "Image too large";
  if (/not an image/i.test(raw)) return "Not an image";
  if (/not found|no such file/i.test(raw)) return "Image not found";
  if (raw.length <= 28) return raw;
  return "Image unavailable";
}

function remoteSourceFileName(source: string): string | undefined {
  const raw = source.trim();
  if (!raw || raw.startsWith("data:")) return undefined;
  return raw.split(/[\\/]/).pop() || undefined;
}

function syncRemoteImageUri(
  source: string,
  serverId: string | undefined,
  workspaceRoot: string | undefined,
): string | null {
  const res = resolveAssistantImageSource(source, workspaceRoot);
  if (!res) return null;
  if (res.kind === "direct") return res.uri;
  const key = sourceCacheKey(serverId, res.cwd, res.path);
  return key ? (getCachedImageDataUri(key) ?? null) : null;
}

function UserMessageLocalImage(props: {
  readonly image: UserImageAttachment;
  readonly onOpen: () => void;
}) {
  const failed = signal(false);

  return (
    <If
      when={!failed()}
      else={
        <View
          class="flex-row items-center gap-1.5 rounded-md bg-muted/60 px-2.5"
          style={{ height: THUMBNAIL_SIZE }}
        >
          <Text class="line-clamp-1 text-xs text-muted-foreground">Image unavailable</Text>
          <Button size="sm" variant="ghost" onPress={() => failed.set(false)}>
            Retry
          </Button>
        </View>
      }
    >
      <View
        role="button"
        accessibilityLabel="Open image"
        onPress={props.onOpen}
        class="overflow-hidden rounded-md bg-muted/60 active:opacity-80"
        style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
      >
        <Image
          src={props.image.uri}
          style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, objectFit: "cover" }}
          onError={() => failed.set(true)}
        />
      </View>
    </If>
  );
}

function UserMessageRemoteImageTile(props: {
  readonly entryKey: string;
  readonly source: string;
  readonly serverId?: string;
  readonly workspaceRoot?: string;
  readonly onOpen: () => void;
  readonly onUriResolved: (key: string, uri: string | null) => void;
}) {
  const port = AssistantImagePortContext();
  const retryTick = signal(0);

  const resolved = computed(() =>
    resolveAssistantImageSource(props.source, props.workspaceRoot),
  );

  const cacheKey = computed(() => {
    const res = resolved();
    if (!res || res.kind !== "file_rpc") return null;
    return sourceCacheKey(props.serverId, res.cwd, res.path);
  });

  // Compute synchronous initial state so `data:` URIs (optimistic + echoed) and cached host
  // images paint on frame 0 without flashing a loading spinner.
  const initial = untracked(() => {
    const res = resolved();
    if (!res) {
      return { phase: "error" as const, uri: null as string | null, error: "Image unavailable" as string | null };
    }
    if (res.kind === "direct") {
      return { phase: "ready" as const, uri: res.uri, error: null };
    }
    const key = cacheKey();
    const hit = key ? getCachedImageDataUri(key) : undefined;
    if (hit) {
      return { phase: "ready" as const, uri: hit, error: null };
    }
    if (!props.serverId || !port) {
      return { phase: "error" as const, uri: null, error: "Host unavailable" };
    }
    return { phase: "loading" as const, uri: null, error: null };
  });

  const phase = signal<"loading" | "ready" | "error">(initial.phase);
  const uri = signal<string | null>(initial.uri);
  const errorText = signal<string | null>(initial.error);

  effect(() => {
    void retryTick();
    const res = resolved();
    const srvId = props.serverId;
    const key = cacheKey();
    let cancelled = false;

    const applyReady = (nextUri: string) => {
      props.onUriResolved(props.entryKey, nextUri);
      if (untracked(phase) === "ready" && untracked(uri) === nextUri) return;
      uri.set(nextUri);
      errorText.set(null);
      phase.set("ready");
    };
    const applyError = (message: string) => {
      props.onUriResolved(props.entryKey, null);
      if (untracked(phase) === "error" && untracked(errorText) === message) return;
      uri.set(null);
      errorText.set(message);
      phase.set("error");
    };

    queueMicrotask(() => {
      if (cancelled) return;
      if (!res) {
        applyError("Image unavailable");
        return;
      }
      if (res.kind === "direct") {
        applyReady(res.uri);
        return;
      }
      if (!srvId || !port) {
        applyError("Host unavailable");
        return;
      }
      if (key) {
        const hit = getCachedImageDataUri(key);
        if (hit) {
          applyReady(hit);
          return;
        }
      }
      phase.set("loading");
      errorText.set(null);
      port
        .readImage(srvId, res.cwd, res.path)
        .then((file) => {
          if (cancelled) return;
          const dataUri = toImageDataUri(file.bytes, file.mimeType);
          if (key) setCachedImageDataUri(key, dataUri);
          applyReady(dataUri);
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          applyError(cause instanceof Error ? cause.message : "Failed to load image");
        });
    });

    return () => {
      cancelled = true;
    };
  });

  const canRetry = () => {
    const res = resolved();
    if (!res) return false;
    if (res.kind === "direct") return true;
    return Boolean(port) && Boolean(props.serverId);
  };

  return (
    <If
      when={phase() === "ready" ? uri() : null}
      else={
        <If
          when={phase() === "error"}
          else={
            <View
              accessibilityLabel="Loading image"
              class="items-center justify-center overflow-hidden rounded-md bg-muted/60"
              style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
            >
              <Spinner diameter={14} tint={token("muted-foreground")} />
            </View>
          }
        >
          <View
            class="flex-row items-center gap-1.5 rounded-md bg-muted/60 px-2.5"
            style={{ height: THUMBNAIL_SIZE }}
          >
            <Text class="line-clamp-1 text-xs text-muted-foreground">
              {shortErrorLabel(errorText())}
            </Text>
            <If when={canRetry()}>
              <Button
                size="sm"
                variant="ghost"
                accessibilityLabel="Retry loading image"
                onPress={() => {
                  const key = cacheKey();
                  if (key) deleteCachedImageDataUri(key);
                  retryTick.update((n) => n + 1);
                }}
              >
                Retry
              </Button>
            </If>
          </View>
        </If>
      }
    >
      {(srcUri) => (
        <View
          role="button"
          accessibilityLabel="Open image"
          onPress={props.onOpen}
          class="overflow-hidden rounded-md bg-muted/60 active:opacity-80"
          style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
        >
          <Image
            src={srcUri()}
            style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, objectFit: "cover" }}
            onError={() => {
              props.onUriResolved(props.entryKey, null);
              uri.set(null);
              errorText.set("Failed to decode image");
              phase.set("error");
            }}
          />
        </View>
      )}
    </If>
  );
}

/**
 * Displays a user message's image thumbnails in a wrapping horizontal row.
 * Prefers explicit local `images` attachments when present (avoiding duplicates with `imageSources`).
 */
export function UserMessageImages(props: UserMessageImagesProps) {
  const localImages = computed(() => props.images ?? []);
  const remoteSources = computed(() =>
    localImages().length > 0 ? [] : (props.imageSources ?? []),
  );
  const indexedSources = computed(() =>
    remoteSources().map((source, index) => ({ key: `${source}:${index}`, source })),
  );

  const viewingLocalIndex = signal<number | null>(null);
  const viewingRemoteKey = signal<string | null>(null);
  const resolvedRemoteUris = signal<Readonly<Record<string, string>>>({});

  const localViewerImages = computed<readonly ImageViewerImage[]>(() =>
    localImages().map((img) => ({
      src: img.uri,
      alt: img.name || undefined,
      fileName: img.name || undefined,
    })),
  );

  const remoteViewerEntries = computed(() => {
    const resolved = resolvedRemoteUris();
    const out: (ImageViewerImage & { readonly key: string })[] = [];
    for (const entry of indexedSources()) {
      const uri =
        resolved[entry.key] ?? syncRemoteImageUri(entry.source, props.serverId, props.workspaceRoot);
      if (!uri) continue;
      const name = remoteSourceFileName(entry.source);
      out.push({ key: entry.key, src: uri, alt: name, fileName: name });
    }
    return out;
  });

  const remoteViewerIndex = computed(() => {
    const key = viewingRemoteKey();
    if (!key) return -1;
    return remoteViewerEntries().findIndex((entry) => entry.key === key);
  });

  const handleRemoteUriResolved = (key: string, nextUri: string | null) => {
    const current = untracked(resolvedRemoteUris)[key] ?? null;
    if (current === nextUri) return;
    resolvedRemoteUris.update((prev) => {
      if (nextUri === null) {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: nextUri };
    });
  };

  return (
    <If when={localImages().length > 0 || indexedSources().length > 0}>
      <View class="flex-row flex-wrap gap-2">
        <Each of={localImages()} key={(img) => img.id}>
          {(img, index) => (
            <UserMessageLocalImage
              image={img()}
              onOpen={() => viewingLocalIndex.set(index())}
            />
          )}
        </Each>
        <Each of={indexedSources()} key={(entry) => entry.key}>
          {(entry) => (
            <UserMessageRemoteImageTile
              entryKey={entry().key}
              source={entry().source}
              serverId={props.serverId}
              workspaceRoot={props.workspaceRoot}
              onOpen={() => viewingRemoteKey.set(entry().key)}
              onUriResolved={handleRemoteUriResolved}
            />
          )}
        </Each>
        <ImageViewer
          open={viewingLocalIndex() !== null}
          images={localViewerImages()}
          initialIndex={viewingLocalIndex() ?? 0}
          onClose={() => viewingLocalIndex.set(null)}
        />
        <ImageViewer
          open={remoteViewerIndex() >= 0}
          images={remoteViewerEntries()}
          initialIndex={Math.max(0, remoteViewerIndex())}
          onClose={() => viewingRemoteKey.set(null)}
        />
      </View>
    </If>
  );
}

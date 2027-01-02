// Renders images inside assistant Markdown replies: direct URLs and Host-RPC local files.
// Shows clear loading, failure (with Retry), and unavailable placeholders; zooms via `ImageViewer`.

import { computed, effect, Image, signal, Text, token, View } from "nsh";

import { Button, ImageViewer, Spinner } from "@/ui";

import {
  clearCachedImageDataUris,
  deleteCachedImageDataUri,
  getCachedImageDataUri,
  resolveAssistantImageSource,
  setCachedImageDataUri,
  toImageDataUri,
} from "./assistant-image";
import { AssistantImagePortContext } from "./image-port";

export function clearAssistantImageCache(): void {
  clearCachedImageDataUris();
}

export interface AssistantReplyImageProps {
  readonly src: string;
  readonly alt?: string;
  readonly title?: string;
  readonly serverId?: string;
  readonly workspaceRoot?: string;
  readonly width?: number;
  readonly height?: number;
  readonly inLink?: boolean;
}

interface ImageDisplayState {
  readonly phase: "loading" | "ready" | "error";
  readonly uri: string | null;
  readonly errorText: string | null;
}

interface AsyncImageResult extends ImageDisplayState {
  readonly key: string;
}

export function AssistantReplyImage(props: AssistantReplyImageProps) {
  const port = AssistantImagePortContext();
  const asyncResult = signal<AsyncImageResult | null>(null);
  const decodeFailedUri = signal<string | null>(null);
  const zoomed = signal(false);
  const retryTick = signal(0);

  const resolved = computed(() => resolveAssistantImageSource(props.src, props.workspaceRoot));

  const cacheKey = computed(() => {
    const res = resolved();
    if (!res || res.kind !== "file_rpc" || !props.serverId) return null;
    return `${props.serverId}|${res.cwd}|${res.path}`;
  });

  // Synchronous states (invalid source, direct URL, missing host/port, cache hit) derive purely.
  const syncState = computed<ImageDisplayState | null>(() => {
    void retryTick();
    const res = resolved();
    if (!res) {
      return { phase: "error", uri: null, errorText: "Image unavailable" };
    }
    if (res.kind === "direct") {
      return { phase: "ready", uri: res.uri, errorText: null };
    }
    if (!props.serverId || !port) {
      return { phase: "error", uri: null, errorText: "Host unavailable to load local image" };
    }
    const key = cacheKey();
    if (key) {
      const hit = getCachedImageDataUri(key);
      if (hit) {
        return { phase: "ready", uri: hit, errorText: null };
      }
    }
    return null;
  });

  const activeRequestKey = computed(() => {
    if (syncState() !== null) return null;
    const key = cacheKey();
    return key ? `${key}|${retryTick()}` : null;
  });

  // Only triggers an async Host RPC fetch when `syncState()` is null; writes happen off-effect.
  effect(() => {
    const reqKey = activeRequestKey();
    if (!reqKey) return;
    const res = resolved();
    const serverId = props.serverId;
    const key = cacheKey();
    if (!res || res.kind !== "file_rpc" || !serverId || !port) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      asyncResult.set({ key: reqKey, phase: "loading", uri: null, errorText: null });
      port
        .readImage(serverId, res.cwd, res.path)
        .then((file) => {
          if (cancelled) return;
          const dataUri = toImageDataUri(file.bytes, file.mimeType);
          if (key) setCachedImageDataUri(key, dataUri);
          asyncResult.set({ key: reqKey, phase: "ready", uri: dataUri, errorText: null });
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          asyncResult.set({
            key: reqKey,
            phase: "error",
            uri: null,
            errorText: cause instanceof Error ? cause.message : "Failed to load image",
          });
        });
    });

    return () => {
      cancelled = true;
    };
  });

  const display = computed<ImageDisplayState>(() => {
    const sync = syncState();
    const base: ImageDisplayState = sync
      ? sync
      : (() => {
          const reqKey = activeRequestKey();
          const asyncVal = asyncResult();
          if (reqKey && asyncVal && asyncVal.key === reqKey) return asyncVal;
          return { phase: "loading", uri: null, errorText: null };
        })();
    if (base.phase === "ready" && base.uri && decodeFailedUri() === base.uri) {
      return { phase: "error", uri: null, errorText: "Failed to decode image" };
    }
    return base;
  });

  const altLabel = () => props.alt || props.title || "Image";
  const viewerAlt = () => props.alt || props.title || undefined;
  const viewerFileName = () => {
    const raw = props.src.trim();
    if (!raw || raw.startsWith("data:")) return undefined;
    return raw.split(/[\\/]/).pop()?.split(/[?#]/)[0] || undefined;
  };
  const thumbWidth = () => Math.min(props.width ?? 360, 480);
  const thumbHeight = () => Math.min(props.height ?? 240, 320);

  return (
    <View class="my-2">
      <If
        when={display().phase === "ready" ? display().uri : null}
        else={
          <View class="flex-row items-center gap-2.5 rounded-lg bg-muted/40 px-3 py-2.5">
            <If
              when={display().phase === "error"}
              else={
                <>
                  <Spinner diameter={14} tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">{`Loading ${altLabel()}…`}</Text>
                </>
              }
            >
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="truncate text-xs font-medium text-foreground">{altLabel()}</Text>
                <Text class="truncate text-xs text-destructive">
                  {display().errorText ?? "Failed to load image"}
                </Text>
              </View>
              <If when={resolved()?.kind === "file_rpc" && Boolean(port) && Boolean(props.serverId)}>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    const key = cacheKey();
                    if (key) deleteCachedImageDataUri(key);
                    decodeFailedUri.set(null);
                    retryTick.update((n) => n + 1);
                  }}
                >
                  Retry
                </Button>
              </If>
            </If>
          </View>
        }
      >
        {(srcUri) => (
          <>
            <View
              role={props.inLink ? undefined : "button"}
              accessibilityLabel={props.inLink ? altLabel() : `Zoom ${altLabel()}`}
              onPress={props.inLink ? undefined : () => zoomed.set(true)}
              class="self-start overflow-hidden rounded-lg bg-ait-card-header"
            >
              <Image
                src={srcUri()}
                style={{ width: thumbWidth(), height: thumbHeight(), objectFit: "contain" }}
                onError={() => decodeFailedUri.set(srcUri())}
              />
            </View>
            <ImageViewer
              image={
                zoomed()
                  ? { src: srcUri(), alt: viewerAlt(), fileName: viewerFileName() }
                  : null
              }
              onClose={() => zoomed.set(false)}
            />
          </>
        )}
      </If>
    </View>
  );
}

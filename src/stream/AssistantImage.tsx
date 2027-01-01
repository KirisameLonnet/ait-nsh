// Renders images inside assistant Markdown replies: direct URLs and Host-RPC local files.
// Shows clear loading, failure (with Retry), and unavailable placeholders; zooms via `ImageViewer`.

import { computed, effect, Image, signal, Text, token, View } from "nsh";

import { Button, ImageViewer, Spinner } from "@/ui";

import { resolveAssistantImageSource, toImageDataUri } from "./assistant-image";
import { AssistantImagePortContext } from "./image-port";

const MAX_CACHE_ENTRIES = 48;
const dataUriCache = new Map<string, string>();

function cacheGet(key: string): string | undefined {
  const hit = dataUriCache.get(key);
  if (!hit) return undefined;
  dataUriCache.delete(key);
  dataUriCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, uri: string): void {
  dataUriCache.delete(key);
  dataUriCache.set(key, uri);
  if (dataUriCache.size > MAX_CACHE_ENTRIES) {
    const oldest = dataUriCache.keys().next().value;
    if (oldest !== undefined) dataUriCache.delete(oldest);
  }
}

export function clearAssistantImageCache(): void {
  dataUriCache.clear();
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

export function AssistantReplyImage(props: AssistantReplyImageProps) {
  const port = AssistantImagePortContext();
  const phase = signal<"idle" | "loading" | "ready" | "error">("idle");
  const uri = signal<string | null>(null);
  const errorText = signal<string | null>(null);
  const zoomed = signal(false);
  const retryTick = signal(0);

  const resolved = computed(() => resolveAssistantImageSource(props.src, props.workspaceRoot));

  const cacheKey = computed(() => {
    const res = resolved();
    if (!res || res.kind !== "file_rpc" || !props.serverId) return null;
    return `${props.serverId}|${res.cwd}|${res.path}`;
  });

  effect(() => {
    void retryTick();
    const res = resolved();
    if (!res) {
      uri.set(null);
      errorText.set("Image unavailable");
      phase.set("error");
      return;
    }
    if (res.kind === "direct") {
      uri.set(res.uri);
      errorText.set(null);
      phase.set("ready");
      return;
    }

    if (!props.serverId || !port) {
      uri.set(null);
      errorText.set("Host unavailable to load local image");
      phase.set("error");
      return;
    }

    const key = cacheKey();
    if (key) {
      const hit = cacheGet(key);
      if (hit) {
        uri.set(hit);
        errorText.set(null);
        phase.set("ready");
        return;
      }
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      phase.set("loading");
      errorText.set(null);
      port
        .readImage(props.serverId!, res.cwd, res.path)
        .then((file) => {
          if (cancelled) return;
          const dataUri = toImageDataUri(file.bytes, file.mimeType);
          if (key) cacheSet(key, dataUri);
          uri.set(dataUri);
          phase.set("ready");
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          uri.set(null);
          errorText.set(cause instanceof Error ? cause.message : "Failed to load image");
          phase.set("error");
        });
    });

    return () => {
      cancelled = true;
    };
  });

  const altLabel = () => props.alt || props.title || "Image";
  const thumbWidth = () => Math.min(props.width ?? 360, 480);
  const thumbHeight = () => Math.min(props.height ?? 240, 320);

  return (
    <View class="my-2">
      <If
        when={phase() === "ready" ? uri() : null}
        else={
          <View class="flex-row items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
            <If
              when={phase() === "error"}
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
                  {errorText() ?? "Failed to load image"}
                </Text>
              </View>
              <If when={resolved()?.kind === "file_rpc" && Boolean(port) && Boolean(props.serverId)}>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    const key = cacheKey();
                    if (key) dataUriCache.delete(key);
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
              class="self-start overflow-hidden rounded-lg border border-border bg-card"
            >
              <Image
                src={srcUri()}
                style={{ width: thumbWidth(), height: thumbHeight(), objectFit: "contain" }}
                onError={() => {
                  uri.set(null);
                  errorText.set("Failed to decode image");
                  phase.set("error");
                }}
              />
            </View>
            <ImageViewer
              image={zoomed() ? { src: srcUri(), alt: altLabel() } : null}
              onClose={() => zoomed.set(false)}
            />
          </>
        )}
      </If>
    </View>
  );
}

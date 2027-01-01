import { Image, Scroll, signal, Text, View, WebView } from "nsh";

import type { FileConflictState } from "@/contracts";
import { Button, ImageViewer, TextView } from "@/ui";

export function MarkdownPreview(props: { markdown: string }) {
  return (
    <Scroll class="min-h-0 flex-1" contentClass="px-6 py-5">
      <View class="w-full max-w-[760px] self-center">
        <TextView markdown={props.markdown} selectable links="open" />
      </View>
    </Scroll>
  );
}

/** Untrusted workspace HTML: no scripts, no stored state. */
export function HtmlPreview(props: { html: string }) {
  return <WebView class="min-h-0 flex-1" html={props.html} javaScriptEnabled={false} incognito />;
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

const CONFLICT_TEXT: Record<Exclude<FileConflictState, "none">, string> = {
  external_modified: "Changed on disk while you were editing.",
  deleted: "Deleted on disk.",
  save_error: "Could not save.",
};

export function FileConflictAlert(props: {
  state: FileConflictState;
  detail: string;
  onReload: () => void;
  onOverwrite: () => void;
  onRetry: () => void;
}) {
  return (
    <If when={props.state !== "none"}>
      <View role="alert" class="flex-row flex-wrap items-center gap-2 bg-muted px-3 py-2">
        <View class="size-1.5 rounded-full bg-destructive" />
        <Text class="min-w-0 flex-1 text-sm text-foreground">
          {props.state === "none"
            ? ""
            : props.state === "save_error" && props.detail
              ? `${CONFLICT_TEXT.save_error} ${props.detail}`
              : CONFLICT_TEXT[props.state]}
        </Text>
        <If when={props.state === "external_modified"}>
          <View class="flex-row gap-1.5">
            <Button size="sm" variant="ghost" onPress={props.onReload}>
              Reload
            </Button>
            <Button size="sm" variant="secondary" onPress={props.onOverwrite}>
              Overwrite
            </Button>
          </View>
        </If>
        <If when={props.state === "deleted"}>
          <Button size="sm" variant="secondary" onPress={props.onOverwrite}>
            Restore
          </Button>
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

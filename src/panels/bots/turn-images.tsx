// The pictures of a turn: files on the Host, read through the port and shown as thumbnails.

import { computed, Image, signal, Text, untracked, View } from "nsh";

import { ImageViewer, type ImageViewerImage, Pressable } from "@/ui";

import { copy } from "./copy";
import { toBase64 } from "./pictures";
import { query } from "./query";
import type { BotScope } from "./scope";

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function TurnImages(props: { scope: BotScope; paths: readonly string[] }) {
  const loadedUris = signal<Readonly<Record<string, string>>>({});
  const viewingPath = signal<string | null>(null);

  const galleryImages = computed(() => {
    const uris = loadedUris();
    const out: (ImageViewerImage & { readonly path: string })[] = [];
    for (const path of props.paths) {
      const uri = uris[path];
      if (!uri) continue;
      const name = fileNameOf(path);
      out.push({ path, src: uri, alt: name, fileName: name });
    }
    return out;
  });

  const viewingIndex = computed(() => {
    const path = viewingPath();
    if (!path) return -1;
    return galleryImages().findIndex((entry) => entry.path === path);
  });

  const handleLoaded = (path: string, uri: string) => {
    if (untracked(loadedUris)[path] === uri) return;
    loadedUris.update((prev) => ({ ...prev, [path]: uri }));
  };

  return (
    <View class="flex-row flex-wrap justify-end gap-2">
      <Each of={[...props.paths]} key={(path) => path}>
        {(path) => (
          <TurnImage
            scope={props.scope}
            path={path()}
            onLoaded={handleLoaded}
            onOpen={() => viewingPath.set(path())}
          />
        )}
      </Each>
      <ImageViewer
        open={viewingIndex() >= 0}
        images={galleryImages()}
        initialIndex={Math.max(0, viewingIndex())}
        onClose={() => viewingPath.set(null)}
      />
    </View>
  );
}

function TurnImage(props: {
  scope: BotScope;
  path: string;
  onLoaded: (path: string, uri: string) => void;
  onOpen: () => void;
}) {
  const name = () => fileNameOf(props.path);
  const source = query(
    () => props.path,
    async () => {
      const file = await props.scope.port.picture(props.scope.ws, props.path);
      const uri = `data:${file.mime};base64,${toBase64(file.bytes)}`;
      props.onLoaded(props.path, uri);
      return uri;
    },
  );
  return (
    // A picture that cannot be read is named instead.
    <If when={source.data()} else={<Text class="text-xs text-muted-foreground">{name()}</Text>}>
      {(uri) => (
        <Pressable accessibilityLabel={copy.openImage} onPress={props.onOpen}>
          <Image src={uri()} class="h-24 w-24 rounded-(--radius)" style={{ objectFit: "cover" }} />
        </Pressable>
      )}
    </If>
  );
}

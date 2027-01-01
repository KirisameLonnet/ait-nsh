// The pictures of a turn: files on the Host, read through the port and shown as thumbnails.

import { Image, signal, Text, View } from "nsh";

import { ImageViewer, Pressable } from "@/ui";

import { copy } from "./copy";
import { toBase64 } from "./pictures";
import { query } from "./query";
import type { BotScope } from "./scope";

export function TurnImages(props: { scope: BotScope; paths: readonly string[] }) {
  return (
    <View class="flex-row flex-wrap justify-end gap-2">
      <Each of={[...props.paths]} key={(path) => path}>
        {(path) => <TurnImage scope={props.scope} path={path()} />}
      </Each>
    </View>
  );
}

function TurnImage(props: { scope: BotScope; path: string }) {
  const name = () => props.path.split(/[\\/]/).pop() ?? props.path;
  const source = query(
    () => props.path,
    async () => {
      const file = await props.scope.port.picture(props.scope.ws, props.path);
      return `data:${file.mime};base64,${toBase64(file.bytes)}`;
    },
  );
  const zoomed = signal(false);
  return (
    // A picture that cannot be read is named instead.
    <If when={source.data()} else={<Text class="text-xs text-muted-foreground">{name()}</Text>}>
      {(uri) => (
        <Pressable accessibilityLabel={copy.openImage} onPress={() => zoomed.set(true)}>
          <Image src={uri()} class="h-24 w-24 rounded-(--radius)" style={{ objectFit: "cover" }} />
          <ImageViewer image={zoomed() ? { src: uri(), alt: name() } : null} onClose={() => zoomed.set(false)} />
        </Pressable>
      )}
    </If>
  );
}

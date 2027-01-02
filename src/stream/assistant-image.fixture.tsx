import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AssistantReplyImage, clearAssistantImageCache } from "./AssistantImage";
import { type AssistantImagePort, AssistantImagePortContext } from "./image-port";

initThemeBus(BUILTIN_THEME_PRESETS);
clearAssistantImageCache();

// 1x1 transparent PNG
const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45,
  180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const callsSig = signal<string[]>([]);
const failFirstSig = signal(true);
const showCachedSig = signal(false);

const DIRECT_PNG_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=";

const mockPort: AssistantImagePort = {
  async readImage(serverId, cwd, path) {
    callsSig.update((prev) => [...prev, `${serverId}|${cwd}|${path}`]);
    if (path.includes("missing.png")) {
      throw new Error("Image file not found");
    }
    if (path.includes("flaky.png") && failFirstSig()) {
      failFirstSig.set(false);
      throw new Error("Temporary read failure");
    }
    return {
      bytes: PNG_BYTES,
      mimeType: "image/png",
      modifiedAt: "2026-01-01T00:00:00Z",
      size: PNG_BYTES.byteLength,
    };
  },
};

mount(() => (
  <AssistantImagePortContext.Provider value={mockPort}>
    <View class="gap-2 p-4">
      <AssistantReplyImage
        src="./assets/ok.png"
        alt="OK chart"
        serverId="s1"
        workspaceRoot="/repo"
        width={60}
        height={40}
      />
      <AssistantReplyImage
        src="/repo/assets/missing.png"
        alt="Missing chart"
        serverId="s1"
        workspaceRoot="/repo"
        width={60}
        height={40}
      />
      <AssistantReplyImage
        src="./flaky.png"
        alt="Flaky chart"
        serverId="s1"
        workspaceRoot="/repo"
        width={60}
        height={40}
      />
      <AssistantReplyImage src={DIRECT_PNG_URI} alt="Direct chart" width={60} height={40} />
      <AssistantReplyImage src="javascript:alert(1)" alt="Invalid chart" width={60} height={40} />
      <AssistantReplyImage
        src="./assets/no-host.png"
        alt="No host chart"
        workspaceRoot="/repo"
        width={60}
        height={40}
      />
      <View role="button" onPress={() => showCachedSig.set(true)}>
        <Text>Mount cached</Text>
      </View>
      <If when={showCachedSig()}>
        <AssistantReplyImage
          src="./assets/ok.png"
          alt="Cached OK chart"
          serverId="s1"
          workspaceRoot="/repo"
          width={60}
          height={40}
        />
      </If>
      <Text>{`calls:${callsSig().join(",")}`}</Text>
    </View>
  </AssistantImagePortContext.Provider>
));

import { mount, Scroll, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type StreamItem,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { clearAssistantImageCache } from "./AssistantImage";
import { type AssistantImagePort, AssistantImagePortContext } from "./image-port";
import { MessageTurnRow } from "./MessageTurn";

initThemeBus(BUILTIN_THEME_PRESETS);
clearAssistantImageCache();

// 1x1 PNG bytes
const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45,
  180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const LOCAL_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";

function UserImagesFixture() {
  const store = createMockAitStore();
  const daemon = createMockDaemonClient();
  const callsSig = signal<string[]>([]);
  const failFlakySig = signal(true);
  const optimisticSig = signal(true);

  const mockPort: AssistantImagePort = {
    async readImage(serverId, cwd, path) {
      callsSig.update((prev) => [...prev, `${serverId}|${cwd}|${path}`]);
      if (path.includes("oversized.png")) {
        throw new Error("File is too large to display");
      }
      if (path.includes("flaky.png") && failFlakySig()) {
        failFlakySig.set(false);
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

  const agentId = "agent-foundation";
  const singleItem: StreamItem = {
    id: "u-single",
    turnId: "t1",
    kind: "user_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 0, 0),
    text: "Single image prompt",
    imageSources: ["/host/provider-images/single.png"],
  };

  const multiItem: StreamItem = {
    id: "u-multi",
    turnId: "t2",
    kind: "user_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 1, 0),
    text: "Three images attached",
    imageSources: [
      "/host/provider-images/m1.png",
      "/host/provider-images/m2.png",
      "/host/provider-images/m3.png",
    ],
  };

  const failedItem: StreamItem = {
    id: "u-failed",
    turnId: "t3",
    kind: "user_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 2, 0),
    text: "Failed images",
    imageSources: [
      "/host/provider-images/flaky.png",
      "/host/provider-images/oversized.png",
    ],
  };

  const imageOnlyItem: StreamItem = {
    id: "u-only",
    turnId: "t4",
    kind: "user_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 3, 0),
    text: "",
    imageSources: ["/host/provider-images/only.png"],
  };

  const optimisticItem = (): StreamItem => ({
    id: "msg:opt-1",
    turnId: "t5",
    kind: "user_message",
    clientMessageId: "opt-1",
    optimistic: optimisticSig() || undefined,
    createdAt: Date.UTC(2026, 0, 1, 10, 4, 0),
    text: "Optimistic local pic",
    imageSources: [LOCAL_DATA_URI],
  });

  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <AssistantImagePortContext.Provider value={mockPort}>
          <Scroll class="flex-1 bg-background">
            <View class="gap-4 bg-background p-4">
              <Text role="button" onPress={() => optimisticSig.set(false)}>
                echo-optimistic
              </Text>
              <View testID="case-single">
                <MessageTurnRow
                  agentId={agentId}
                  row={{ id: "r-single", turnId: "t1", kind: "item", item: singleItem }}
                />
              </View>
              <View testID="case-multi">
                <MessageTurnRow
                  agentId={agentId}
                  row={{ id: "r-multi", turnId: "t2", kind: "item", item: multiItem }}
                />
              </View>
              <View testID="case-failed">
                <MessageTurnRow
                  agentId={agentId}
                  row={{ id: "r-failed", turnId: "t3", kind: "item", item: failedItem }}
                />
              </View>
              <View testID="case-only">
                <MessageTurnRow
                  agentId={agentId}
                  row={{ id: "r-only", turnId: "t4", kind: "item", item: imageOnlyItem }}
                />
              </View>
              <View testID="case-optimistic">
                <MessageTurnRow
                  agentId={agentId}
                  row={{ id: "msg:opt-1", turnId: "t5", kind: "item", item: optimisticItem() }}
                />
              </View>
              <Text testID="rpc-calls">{`calls:${callsSig().join(",")}`}</Text>
            </View>
          </Scroll>
        </AssistantImagePortContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <UserImagesFixture />);

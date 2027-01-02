import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
} from "@/contracts";
import { type FileWatchPort, FileWatchPortContext } from "@/panels/files";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { FileEditor } from "./FilePanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const disk = {
  content: "---\ntitle: Guide\ntags: [alpha, beta]\n---\n\n# Hello World\n\nOriginal body line.",
  revision: "r1",
};
const writes = signal(0);
const diskSnapshot = signal(disk.content);
let triggerExternal: (() => void) | undefined;

const store = createMockAitStore();
const daemon = {
  ...createMockDaemonClient(),
  readFile: async () => ({ content: disk.content, revision: disk.revision, modifiedAt: 100 }),
  writeFile: async (_ws: string, _path: string, content: string, expectedRevision?: string) => {
    writes.update((n) => n + 1);
    if (expectedRevision !== undefined && expectedRevision !== disk.revision) {
      throw new Error("revision mismatch");
    }
    disk.content = content;
    disk.revision = `${disk.revision}+`;
    diskSnapshot.set(disk.content);
    return { revision: disk.revision, modifiedAt: 200 };
  },
};

const watchPort: FileWatchPort = {
  watchFile: (_serverId, _cwd, _path, onChange) => {
    triggerExternal = onChange;
    return () => {
      triggerExternal = undefined;
    };
  },
};

function EditorFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <FileWatchPortContext.Provider value={watchPort}>
          <View class="flex-1 flex-col bg-background">
            <View class="flex-row items-center gap-2 p-2">
              <Button
                size="sm"
                onPress={() => {
                  disk.content = "---\ntitle: Guide\ntags: [alpha, beta]\n---\n\n# Hello World\n\nDisk external edit.";
                  disk.revision = "r2";
                  diskSnapshot.set(disk.content);
                  triggerExternal?.();
                }}
              >
                Simulate external edit
              </Button>
              <Text accessibilityLabel="write-count">{`writes:${writes()}`}</Text>
              <Text accessibilityLabel="disk-line">
                {`disk:${diskSnapshot().split("\n").pop() ?? ""}`}
              </Text>
            </View>
            <FileEditor workspaceId="wks-foundation" path="README.md" />
          </View>
        </FileWatchPortContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <EditorFixture />);

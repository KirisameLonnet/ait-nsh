import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { type ImportSessionPreviewPort, ImportSessionPreviewPortContext } from "./import-preview-port";
import { ImportSessionPreview } from "./ImportSessionPreview";

initThemeBus(BUILTIN_THEME_PRESETS);

const supportedSig = signal(true);
const failSig = signal(false);
const logSig = signal<string[]>([]);

const port: ImportSessionPreviewPort = {
  canPreview: () => supportedSig(),
  async loadPreview(req) {
    logSig.update((prev) => [...prev, `${req.providerId}:${req.providerHandleId}:${req.cursor ?? "latest"}`]);
    if (failSig()) throw new Error("Could not read history from host");
    if (req.cursor === "older-1") {
      return {
        providerId: req.providerId,
        providerHandleId: req.providerHandleId,
        cwd: req.cwd,
        title: "Old session",
        lastActivityAt: "2026-01-01T00:00:00Z",
        active: false,
        entries: [{ key: "e0", kind: "user", text: "Earlier prompt", timestamp: "2026-01-01T00:00:00Z" }],
        olderCursor: null,
        hasOlder: false,
      };
    }
    return {
      providerId: req.providerId,
      providerHandleId: req.providerHandleId,
      cwd: req.cwd,
      title: "Refactor parser",
      lastActivityAt: "2026-01-02T00:00:00Z",
      active: true,
      entries: [
        { key: "e1", kind: "user", text: "Fix lexer bug", timestamp: "2026-01-02T00:00:00Z" },
        { key: "e2", kind: "reasoning", text: "Checking token boundary handling", timestamp: "2026-01-02T00:00:02Z" },
        {
          key: "e3",
          kind: "todo",
          items: [
            { id: "t1", text: "Inspect lexer state", completed: true },
            { id: "t2", text: "Add regression test", completed: false },
          ],
          timestamp: "2026-01-02T00:00:03Z",
        },
        { key: "e4", kind: "assistant", text: "Found the issue in `token.ts`", timestamp: "2026-01-02T00:00:05Z" },
      ],
      olderCursor: "older-1",
      hasOlder: true,
    };
  },
};

mount(() => (
  <ImportSessionPreviewPortContext.Provider value={port}>
    <View class="gap-3 p-4">
      <ImportSessionPreview
        serverId="s1"
        session={{
          providerId: "claude-code",
          providerLabel: "Claude Code",
          providerHandleId: "handle-1",
          cwd: "/repo",
          title: "Refactor parser",
          updatedAt: Date.now(),
        }}
        onBack={() => logSig.update((prev) => [...prev, "back"])}
      />
      <View class="flex-row gap-2">
        <View role="button" onPress={() => failSig.update((v) => !v)}>
          <Text>toggle-fail</Text>
        </View>
        <View role="button" onPress={() => supportedSig.update((v) => !v)}>
          <Text>toggle-supported</Text>
        </View>
      </View>
      <Text>{logSig().join("|")}</Text>
    </View>
  </ImportSessionPreviewPortContext.Provider>
));

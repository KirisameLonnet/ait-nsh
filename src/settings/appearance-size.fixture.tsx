// Test fixture for Appearance font family, text sizing, component density, and extreme layout bounds.

import { fontScale, mount, Scroll, signal, Text, token, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
  type StreamItem,
} from "@/contracts";
import { AppShell, registerAllPanels } from "@/shell";
import { MessageTurnRow } from "@/stream";
import {
  applyAppearancePreferences,
  BUILTIN_THEME_PRESETS,
  initThemeBus,
  resetAppearancePreferences,
} from "@/theme";
import { Button, DiffView, Editor, IconButton, Input, PlusIcon } from "@/ui";

import { AppearanceSettingsPage } from "./AppSettingsPages";
import { setInstalledSystemFontsForTest } from "./system-fonts";

initThemeBus(BUILTIN_THEME_PRESETS);
resetAppearancePreferences();

const MOCK_FONTS = [
  { family: "Inter", monospace: false },
  { family: "Georgia", monospace: false },
  { family: "JetBrains Mono", monospace: true },
  { family: "Fira Code", monospace: true },
] as const;

setInstalledSystemFontsForTest(MOCK_FONTS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();
registerAllPanels(panels, {});

const modeSig = signal<"probe" | "shell">("probe");

const SAMPLE_USER_ITEM: Extract<StreamItem, { kind: "user_message" }> = {
  id: "msg-user-1",
  turnId: "turn-1",
  kind: "user_message",
  text: "Check that message text size stays independent of UI text size.",
  createdAt: 1_767_200_000_000,
};

const SAMPLE_ASSISTANT_ITEM: Extract<StreamItem, { kind: "assistant_message" }> = {
  id: "msg-asst-1",
  turnId: "turn-1",
  kind: "assistant_message",
  markdown: "Assistant body paragraph with `inlineCode()`.",
  streaming: false,
  createdAt: 1_767_200_005_000,
};

const SAMPLE_THOUGHT_ITEM: Extract<StreamItem, { kind: "thought" }> = {
  id: "msg-thought-1",
  turnId: "turn-1",
  kind: "thought",
  text: "Reasoning trace body should follow message text size without compounding.",
  streaming: false,
  elapsedMs: 1200,
  createdAt: 1_767_200_002_000,
};

const SAMPLE_PATCH = [
  "diff --git a/sample.ts b/sample.ts",
  "--- a/sample.ts",
  "+++ b/sample.ts",
  "@@ -1,2 +1,2 @@",
  "-export const size = 13;",
  "+export const size = 16;",
].join("\n");

function applyPreset(patch: Partial<ReturnType<typeof store.settings>>) {
  store.updateSettings(patch);
  applyAppearancePreferences({
    ...store.settings(),
    installedFonts: MOCK_FONTS,
  });
}

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <CommandRegistryContext.Provider value={commands}>
            <PanelRegistryContext.Provider value={panels}>
              <View class="min-h-0 flex-1 bg-background">
                <View class="flex-row flex-wrap items-center gap-1.5 px-3 py-1.5">
                  <Button size="sm" onPress={() => modeSig.set("probe")}>
                    Mode Probe
                  </Button>
                  <Button size="sm" onPress={() => modeSig.set("shell")}>
                    Mode Shell
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontFamily: "",
                        monoFontFamily: "",
                        uiFontSize: 13,
                        bodyFontSize: 14,
                        codeFontSize: 13,
                        uiDensity: "default",
                      })
                    }
                  >
                    Preset Default
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontSize: 21,
                        bodyFontSize: 21,
                        codeFontSize: 22,
                        uiDensity: "large",
                      })
                    }
                  >
                    Preset Max
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontSize: 10,
                        bodyFontSize: 10,
                        codeFontSize: 9,
                        uiDensity: "compact",
                      })
                    }
                  >
                    Preset Min
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontSize: 19,
                        bodyFontSize: 14,
                      })
                    }
                  >
                    Preset Ui19 Body14
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontSize: 13,
                        bodyFontSize: 20,
                      })
                    }
                  >
                    Preset Ui13 Body20
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontFamily: "NonExistentFontXYZ",
                        monoFontFamily: "MissingMonoXYZ",
                      })
                    }
                  >
                    Preset Missing Font
                  </Button>
                  <Button
                    size="sm"
                    onPress={() =>
                      applyPreset({
                        uiFontSize: Number.NaN,
                        bodyFontSize: 999,
                        codeFontSize: -10,
                        uiDensity: "giant" as never,
                        uiFontFamily: "Bad;Font{Name}",
                        monoFontFamily: "Bad<Mono>",
                      })
                    }
                  >
                    Preset Bad Values
                  </Button>
                </View>

                <If
                  when={modeSig() === "probe"}
                  else={
                    <View testID="shell-stage" class="min-h-0 flex-1">
                      <AppShell />
                    </View>
                  }
                >
                  <Scroll class="min-h-0 flex-1" contentClass="gap-5 p-4">
                    <View testID="probe-controls" class="gap-3">
                      <Text testID="probe-ui-text" class="text-sm text-foreground">
                        Interface sample label
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <Button testID="probe-button-md" size="md" onPress={() => {}}>
                          Sample Action
                        </Button>
                        <IconButton
                          testID="probe-icon-btn"
                          size="md"
                          icon={PlusIcon}
                          accessibilityLabel="Probe icon action"
                          onPress={() => {}}
                        />
                        <View class="w-48">
                          <Input
                            testID="probe-input-md"
                            size="md"
                            value="Sample input"
                            accessibilityLabel="Probe input"
                          />
                        </View>
                      </View>
                      <Text testID="probe-state">
                        {`state:${JSON.stringify({
                          uiFontFamily: store.settings().uiFontFamily,
                          monoFontFamily: store.settings().monoFontFamily,
                          uiFontSize: store.settings().uiFontSize,
                          bodyFontSize: store.settings().bodyFontSize,
                          codeFontSize: store.settings().codeFontSize,
                          uiDensity: store.settings().uiDensity,
                          fontScale: Number(fontScale().toFixed(3)),
                          tokenSans: String(token("font-sans")),
                          tokenMono: String(token("font-mono")),
                        })}`}
                      </Text>
                    </View>

                    <View testID="probe-messages" class="gap-3">
                      <MessageTurnRow
                        agentId="agent-foundation"
                        row={{ kind: "item", id: "r-user", turnId: "turn-1", item: SAMPLE_USER_ITEM }}
                      />
                      <MessageTurnRow
                        agentId="agent-foundation"
                        row={{ kind: "item", id: "r-thought", turnId: "turn-1", item: SAMPLE_THOUGHT_ITEM }}
                      />
                      <MessageTurnRow
                        agentId="agent-foundation"
                        row={{ kind: "item", id: "r-asst", turnId: "turn-1", item: SAMPLE_ASSISTANT_ITEM }}
                      />
                    </View>

                    <View testID="probe-code-surfaces" class="gap-2">
                      <View class="h-24">
                        <Editor
                          testID="probe-editor"
                          value="const greeting = 'hello';"
                          language="typescript"
                          readOnly
                          fontFamily={store.settings().monoFontFamily || undefined}
                          fontSize={store.settings().codeFontSize}
                        />
                      </View>
                      <View class="h-24">
                        <DiffView
                          testID="probe-diff"
                          patch={SAMPLE_PATCH}
                          layout="unified"
                          fontFamily={store.settings().monoFontFamily || undefined}
                          fontSize={store.settings().codeFontSize}
                        />
                      </View>
                    </View>

                    <AppearanceSettingsPage />
                  </Scroll>
                </If>
              </View>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));

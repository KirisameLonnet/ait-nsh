import type { MicrophonePermission } from "ait-voice-pcm";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";
import { MicrophoneContext, type MicrophonePort } from "@/voice/microphone";

import {
  AboutSettingsPage,
  AppearanceSettingsPage,
  DiagnosticsSettingsPage,
  GeneralSettingsPage,
  LayoutSettingsPage,
  NotificationsSettingsPage,
  PermissionsSettingsPage,
} from "./AppSettingsPages";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const tabSig = signal<
  "general" | "appearance" | "layout" | "notifications" | "permissions" | "diagnostics" | "about"
>("general");
const micPermSig = signal<MicrophonePermission>("denied");
let micPermReads = 0;

const microphonePort: MicrophonePort = {
  isSupported: () => true,
  permission: async () => {
    micPermReads += 1;
    return micPermSig();
  },
  requestPermission: async () => {
    if (micPermSig() === "undetermined") micPermSig.set("granted");
    return micPermSig();
  },
  test: () => ({
    view: () => ({ level: 0.2, failure: null }),
    stop: () => {},
  }),
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <MicrophoneContext.Provider value={microphonePort}>
          <View class="flex-1 gap-3 bg-background p-4">
            <View class="flex-row flex-wrap gap-2">
              <Button size="sm" onPress={() => tabSig.set("general")}>Tab General</Button>
              <Button size="sm" onPress={() => tabSig.set("appearance")}>Tab Appearance</Button>
              <Button size="sm" onPress={() => tabSig.set("layout")}>Tab Layout</Button>
              <Button size="sm" onPress={() => tabSig.set("notifications")}>Tab Notifications</Button>
              <Button size="sm" onPress={() => tabSig.set("permissions")}>Tab Permissions</Button>
              <Button size="sm" onPress={() => tabSig.set("diagnostics")}>Tab Diagnostics</Button>
              <Button size="sm" onPress={() => tabSig.set("about")}>Tab About</Button>
              <Button size="sm" onPress={() => micPermSig.set("granted")}>Grant Mic</Button>
            </View>
            <If when={tabSig() === "general"}>
              <GeneralSettingsPage />
            </If>
            <If when={tabSig() === "appearance"}>
              <AppearanceSettingsPage />
            </If>
            <If when={tabSig() === "layout"}>
              <LayoutSettingsPage />
            </If>
            <If when={tabSig() === "notifications"}>
              <NotificationsSettingsPage />
            </If>
            <If when={tabSig() === "permissions"}>
              <PermissionsSettingsPage />
            </If>
            <If when={tabSig() === "diagnostics"}>
              <DiagnosticsSettingsPage />
            </If>
            <If when={tabSig() === "about"}>
              <AboutSettingsPage />
            </If>
            <Text>
              {`state:${JSON.stringify({
                defaultSendBehavior: store.settings().defaultSendBehavior,
                serviceUrlMode: store.settings().serviceUrlMode,
                browserIncognito: store.settings().browserIncognito,
                browserSearchEngine: store.settings().browserSearchEngine,
                browserCustomSearchUrl: store.settings().browserCustomSearchUrl,
                browserShowAgentCursor: store.settings().browserShowAgentCursor,
                explorerFilesDest: store.settings().panelDestinations?.explorerFiles,
                diffFilesDest: store.settings().panelDestinations?.diffFiles,
                pullRequestsDest: store.settings().panelDestinations?.pullRequests,
                notificationsEnabled: store.settings().notifications?.enabled,
                scheduleDone: store.settings().notifications?.scheduleDone,
                micPermReads,
              })}`}
            </Text>
          </View>
        </MicrophoneContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));

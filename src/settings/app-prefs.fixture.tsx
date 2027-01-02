import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import {
  AboutSettingsPage,
  AppearanceSettingsPage,
  GeneralSettingsPage,
  LayoutSettingsPage,
  NotificationsSettingsPage,
} from "./AppSettingsPages";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const tabSig = signal<"general" | "appearance" | "layout" | "notifications" | "about">("general");

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <View class="flex-1 gap-3 bg-background p-4">
          <View class="flex-row gap-2">
            <Button size="sm" onPress={() => tabSig.set("general")}>Tab General</Button>
            <Button size="sm" onPress={() => tabSig.set("appearance")}>Tab Appearance</Button>
            <Button size="sm" onPress={() => tabSig.set("layout")}>Tab Layout</Button>
            <Button size="sm" onPress={() => tabSig.set("notifications")}>Tab Notifications</Button>
            <Button size="sm" onPress={() => tabSig.set("about")}>Tab About</Button>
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
          <If when={tabSig() === "about"}>
            <AboutSettingsPage />
          </If>
          <Text>
            {`state:${JSON.stringify({
              serviceUrlMode: store.settings().serviceUrlMode,
              browserIncognito: store.settings().browserIncognito,
              fileDest: store.settings().panelDestinations?.file,
              scheduleDone: store.settings().notifications?.scheduleDone,
            })}`}
          </Text>
        </View>
      </AitStoreContext.Provider>
    )}
  </Window>
));

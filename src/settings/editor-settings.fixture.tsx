import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { EditorSettingsSection } from "./EditorSettingsSection";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <View class="flex-1 bg-background p-4">
          <EditorSettingsSection />
          <Text>size:{store.settings().codeFontSize}</Text>
        </View>
      </AitStoreContext.Provider>
    )}
  </Window>
));

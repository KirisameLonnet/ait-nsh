import { mount, Scroll, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import {
  activeThemeId,
  BUILTIN_THEME_PRESETS,
  createSampleWallpaperPng,
  initThemeBus,
  materialContrast,
  materialSeedHex,
  materialVariant,
} from "@/theme";

import { PaletteSection } from "./PaletteSection";
import { setSettingsPaneWidth } from "./settings-ui";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const SAMPLE_PNG = createSampleWallpaperPng();

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <Scroll class="flex-1 bg-background">
          <View
            class="w-full max-w-[720px] self-center gap-4 p-4"
            onLayout={(event) => setSettingsPaneWidth(Math.round(event.bounds.size.width))}
          >
            <PaletteSection onPickImageBytes={() => Promise.resolve(SAMPLE_PNG)} />
            <Text testID="palette-debug-state">
              {`palette:${JSON.stringify({
                activeId: activeThemeId(),
                seedHex: materialSeedHex(),
                variant: materialVariant(),
                contrast: materialContrast(),
              })}`}
            </Text>
          </View>
        </Scroll>
      </AitStoreContext.Provider>
    )}
  </Window>
));

export { Storage };

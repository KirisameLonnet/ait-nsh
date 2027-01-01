import { Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Slider } from "@/ui";

import { isNarrow, SettingsCard } from "./settings-ui";

/**
 * Native editor settings section.
 * Only settings wired to the native Editor panel (`codeFontSize`) live here.
 */
export function EditorSettingsSection() {
  const store = AitStoreContext();

  return (
    <View class="gap-6">
      <SettingsCard class="gap-4 p-5">
        <View
          class={
            isNarrow()
              ? "flex-col gap-3"
              : "flex-row items-center justify-between gap-4"
          }
        >
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">Code font size</Text>
            <Text class="text-xs text-muted-foreground">
              Applies to the file editor and code views.
            </Text>
          </View>
          <View
            class={
              isNarrow()
                ? "min-h-[44px] w-full flex-row items-center gap-3"
                : "w-40 flex-row items-center gap-3"
            }
          >
            <Slider
              class="flex-1"
              min={10}
              max={24}
              step={1}
              value={store.settings().codeFontSize}
              accessibilityLabel="Code font size"
              onValueChange={(value) => store.updateSettings({ codeFontSize: Math.round(value) })}
            />
            <Text class="w-10 text-right text-xs text-muted-foreground">
              {store.settings().codeFontSize}pt
            </Text>
          </View>
        </View>
      </SettingsCard>
    </View>
  );
}

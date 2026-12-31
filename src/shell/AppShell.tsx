import { Scroll, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import {
  activeThemeId,
  allThemePresets,
  appearanceMode,
  applyThemePreset,
  setAppearance,
  SURFACE_TIER,
} from "@/theme";
import { Button, FloatingChrome, ReadingCanvas, SpringReveal } from "@/ui";

/**
 * Quiet, uncluttered Wave 0 placeholder shell demonstrating surface gating,
 * single-frame theme hot-switching, and frozen store contracts.
 * Shard A will replace this file with the full adaptive AppShell.
 */
export function AppShell() {
  const store = AitStoreContext();

  return (
    <ReadingCanvas class="flex-1 flex-col">
      <FloatingChrome
        chromeRole="header"
        class="flex-row items-center justify-between px-5 py-2.5"
      >
        <View class="flex-row items-center gap-2.5">
          <Text class="text-sm font-medium text-foreground">Ait</Text>
          <Text class="text-xs text-muted-foreground">{SURFACE_TIER}</Text>
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            size="sm"
            variant={appearanceMode() === "system" ? "secondary" : "ghost"}
            onPress={() => setAppearance("system")}
          >
            System
          </Button>
          <Button
            size="sm"
            variant={appearanceMode() === "light" ? "secondary" : "ghost"}
            onPress={() => setAppearance("light")}
          >
            Light
          </Button>
          <Button
            size="sm"
            variant={appearanceMode() === "dark" ? "secondary" : "ghost"}
            onPress={() => setAppearance("dark")}
          >
            Dark
          </Button>
        </View>
      </FloatingChrome>

      <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 28, paddingVertical: 32 }}>
        <SpringReveal from="up" distance={6} class="w-full max-w-[760px] self-center gap-6">
          <View class="gap-1.5">
            <Text class="text-lg font-medium text-foreground">
              {store.activeWorkspace()?.title ?? "Workspace"}
            </Text>
            <Text class="text-sm text-muted-foreground">
              Quiet NSH 0.12 foundation · pick a palette to test atomic theme switching.
            </Text>
          </View>

          <View class="flex-row flex-wrap gap-1.5">
            <Each of={allThemePresets()} key={(preset) => preset.id}>
              {(preset) => (
                <Button
                  size="sm"
                  variant={activeThemeId() === preset().id ? "default" : "ghost"}
                  onPress={() => applyThemePreset(preset())}
                >
                  {preset().label}
                </Button>
              )}
            </Each>
          </View>
        </SpringReveal>
      </Scroll>
    </ReadingCanvas>
  );
}

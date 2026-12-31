import { platform, Scroll, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import {
  activeThemeId,
  allThemePresets,
  appearanceMode,
  applyThemePreset,
  setAppearance,
  SURFACE_TIER,
} from "@/theme";
import { Badge, Button, FloatingChrome, ReadingCanvas, SpringReveal } from "@/ui";

/**
 * Minimal Wave 0 placeholder shell demonstrating the surface gate, live theme hot-switching,
 * and frozen store contracts. Shard A will replace this file with the full adaptive AppShell.
 */
export function AppShell() {
  const store = AitStoreContext();

  return (
    <ReadingCanvas class="flex-1 flex-col">
      <FloatingChrome
        chromeRole="header"
        class="flex-row items-center justify-between px-4 py-3"
      >
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-foreground">Ait NSH Foundation</Text>
          <Badge variant="default">{SURFACE_TIER}</Badge>
          <Badge variant="outline">{`${platform.os} ${platform.version}`}</Badge>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            size="sm"
            variant={appearanceMode() === "system" ? "default" : "ghost"}
            onPress={() => setAppearance("system")}
          >
            System
          </Button>
          <Button
            size="sm"
            variant={appearanceMode() === "light" ? "default" : "ghost"}
            onPress={() => setAppearance("light")}
          >
            Light
          </Button>
          <Button
            size="sm"
            variant={appearanceMode() === "dark" ? "default" : "ghost"}
            onPress={() => setAppearance("dark")}
          >
            Dark
          </Button>
        </View>
      </FloatingChrome>

      <Scroll class="flex-1" contentStyle={{ padding: 20, gap: 16 }}>
        <SpringReveal class="gap-3">
          <View class="gap-1">
            <Text class="text-lg font-semibold text-foreground">
              {store.activeWorkspace()?.title ?? "No active workspace"}
            </Text>
            <Text class="text-sm text-muted-foreground">
              Wave 0 UI Foundation is ready for parallel Shards A–F. Select any preset below to
              verify single-frame theme hot-switching.
            </Text>
          </View>

          <View class="flex-row flex-wrap gap-2">
            <Each of={allThemePresets()} key={(preset) => preset.id}>
              {(preset) => (
                <Button
                  size="sm"
                  variant={activeThemeId() === preset().id ? "default" : "outline"}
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

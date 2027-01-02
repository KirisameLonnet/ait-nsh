import { mount, signal, Text, View } from "nsh";

import { applyThemeById, BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import {
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui";

initThemeBus(BUILTIN_THEME_PRESETS);

const selectVal = signal<string | null>("alpha");

mount(() => (
  <View class="flex-1 gap-4 bg-background p-6">
    <View class="flex-row gap-2">
      <Button size="sm" onPress={() => applyThemeById("ait-quiet-default")}>
        Theme Default
      </Button>
      <Button size="sm" onPress={() => applyThemeById("ait-ghostty")}>
        Theme Ghostty
      </Button>
    </View>

    <View class="flex-row items-center gap-4">
      <Menu>
        <MenuTrigger variant="secondary" size="sm">
          Open Menu
        </MenuTrigger>
        <MenuContent minWidth={220}>
          <MenuItem>Menu Row One</MenuItem>
          <MenuSub>
            <MenuSubTrigger>Open Submenu</MenuSubTrigger>
            <MenuSubContent>
              <MenuItem>Submenu Row One</MenuItem>
              <MenuItem>Submenu Row Two</MenuItem>
            </MenuSubContent>
          </MenuSub>
          <MenuItem>Menu Row Two</MenuItem>
        </MenuContent>
      </Menu>

      <Popover>
        <PopoverTrigger variant="secondary" size="sm">
          Open Popover
        </PopoverTrigger>
        <PopoverContent width={220}>
          <View class="h-24 justify-center">
            <Text class="text-sm text-popover-foreground">Popover Surface Sample</Text>
          </View>
        </PopoverContent>
      </Popover>

      <Select value={selectVal()} onValueChange={(v) => selectVal.set(v)}>
        <SelectTrigger size="sm" accessibilityLabel="Open Select">
          <SelectValue placeholder="Pick" />
        </SelectTrigger>
        <SelectContent minWidth={200}>
          <SelectItem value="alpha">Select Option Alpha</SelectItem>
          <SelectItem value="beta">Select Option Beta</SelectItem>
        </SelectContent>
      </Select>
    </View>
  </View>
));

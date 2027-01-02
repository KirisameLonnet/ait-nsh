// The keyboard shortcuts sheet (`?`): every row of the table with the keys that fire it now.

import { computed, keymap, linkedSignal, Scroll, Text, View } from "nsh";

import { CommandRegistryContext } from "@/contracts";
import { Dialog, DialogContent, DialogHeader, DialogTitle, SearchInput } from "@/ui";

import { isMac } from "./commands";
import { jumpKeys, type ShortcutSection, SHORTCUTS } from "./shortcuts";
import { setShortcutsOpen, shortcutsOpen } from "./state";

const SECTIONS: readonly ShortcutSection[] = [
  "General",
  "Projects & Workspaces",
  "Tabs & Panes",
  "Layout",
  "Agent Input",
];

export function ShortcutsDialog() {
  const registry = CommandRegistryContext();
  // Empty again each time the sheet opens.
  const query = linkedSignal(() => (shortcutsOpen() ? "" : ""));

  const label = (keys: string) => {
    try {
      return keys === "shift+/" ? "?" : keymap.label(keys);
    } catch {
      return keys;
    }
  };
  const sections = computed(() => {
    const jumps = jumpKeys(isMac());
    const text = query().trim().toLowerCase();
    const digits = (modifier: string) => label(`${modifier}+1`).replace(/1$/, "1-9");
    return SECTIONS.map((title) => ({
      title,
      rows: [
        ...SHORTCUTS.filter((row) => row.section === title).flatMap((row) => {
          const keys = registry.shortcutFor(row.id);
          return keys ? [{ id: row.id, label: row.label, keys: label(keys) }] : [];
        }),
        ...(title === "Projects & Workspaces"
          ? [{ id: "jump-workspace", label: "Jump to workspace", keys: digits(jumps.workspace) }]
          : []),
        ...(title === "Tabs & Panes"
          ? [{ id: "jump-tab", label: "Jump to tab", keys: digits(jumps.tab) }]
          : []),
      ].filter((row) => !text || `${row.label} ${row.keys}`.toLowerCase().includes(text)),
    })).filter((section) => section.rows.length > 0);
  });

  return (
    <Dialog open={shortcutsOpen()} onOpenChange={(open) => setShortcutsOpen(open)}>
      <DialogContent width={520}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        <SearchInput
          size="sm"
          placeholder="Search shortcuts"
          accessibilityLabel="Search shortcuts"
          value={query()}
          onValueChange={(value) => query.set(value)}
        />
        <Scroll class="max-h-[420px]">
          <View class="gap-4">
            <Each of={sections()} key={(section) => section.title}>
              {(section) => (
                <View class="gap-1">
                  <Text class="text-xs font-semibold text-muted-foreground">{section().title}</Text>
                  <Each of={section().rows} key={(row) => row.id}>
                    {(row) => (
                      <View class="flex-row items-center justify-between gap-3 py-1.5">
                        <Text class="min-w-0 flex-1 text-sm text-foreground">{row().label}</Text>
                        <Text class="font-mono text-xs text-muted-foreground">{row().keys}</Text>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </DialogContent>
    </Dialog>
  );
}

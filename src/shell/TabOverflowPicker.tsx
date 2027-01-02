// Expandable per-pane tab picker shown to the left of `+` only when a pane's tab strip overflows.
// Built on shadcn-nsh `Popover` + `Command` so it shares the same translucent material and search.

import { computed, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  Command,
  CommandEmpty,
  type CommandItem,
  Icon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  tooltipBubble,
} from "@/ui";

import { useShell } from "./actions";
import { TabIcon } from "./ChromeTab";
import { panelTitle } from "./PanelHost";

/** Show a borderless search box at the top of the picker when a pane has more than 8 tabs. */
export const TAB_PICKER_SEARCH_THRESHOLD = 8;

export function TabOverflowPicker(props: {
  readonly panels: readonly OpenWorkspacePanel[];
  readonly activePanelId: string | undefined;
  readonly onSelectPanel: (panel: OpenWorkspacePanel) => void;
}) {
  const shell = useShell();
  const open = signal(false);
  let closingRowId: string | null = null;

  const panelById = computed(() => new Map(props.panels.map((p) => [p.panelId, p])));
  const searchable = () => props.panels.length > TAB_PICKER_SEARCH_THRESHOLD;

  const items = computed<CommandItem[]>(() =>
    props.panels.map((panel) => ({
      id: panel.panelId,
      label: panelTitle(shell, panel),
      checked: panel.panelId === props.activePanelId,
    })),
  );

  const handleCloseRow = (panel: OpenWorkspacePanel) => {
    closingRowId = panel.panelId;
    queueMicrotask(() => {
      if (closingRowId === panel.panelId) closingRowId = null;
    });
    shell.requestClose([panel]);
  };

  return (
    <Popover open={open()} onOpenChange={(next) => open.set(next)}>
      <PopoverTrigger
        variant="ghost"
        size="sm"
        class="h-6 w-6 min-w-0 p-0"
        icon={ChevronDownIcon}
        accessibilityLabel="All tabs"
        tooltip={tooltipBubble("All tabs")}
      />
      <PopoverContent align="end" width={280} scrollable={false} style={{ padding: 0 }}>
        <Command
          items={items()}
          searchable={searchable()}
          autoFocus={searchable()}
          placeholder="Search tabs…"
          accessibilityLabel="All tabs"
          searchAccessibilityLabel="Search tabs"
          class="bg-transparent shadow-none"
          style={{ backgroundColor: "transparent", borderWidth: 0, boxShadow: "none" }}
          searchBarClass="h-9 border-b-0 px-2.5"
          searchBarStyle={{ borderBottomWidth: 0 }}
          searchClass="h-9 text-[13px]"
          listStyle={{ maxHeight: 320 }}
          empty={<CommandEmpty label="No matching tabs" />}
          onSelect={(id) => {
            if (closingRowId === id) return;
            const target = panelById().get(id);
            if (!target) return;
            open.set(false);
            props.onSelectPanel(target);
          }}
          renderItem={(entry) => {
            const panel = panelById().get(entry.id);
            if (!panel) return <View />;
            const closable = shell.registry.get(panel.target.kind)?.closable !== false;
            return (
              <View class="min-h-8 flex-row items-center gap-2 px-2 py-1">
                <TabIcon panel={panel} active={Boolean(entry.checked)} />
                <Text
                  class="min-w-0 flex-1 text-[13px] text-popover-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {entry.label}
                </Text>
                <If when={entry.checked}>
                  <Icon icon={CheckIcon} size={13} tint={token("primary")} />
                </If>
                <If when={closable}>
                  <BaseButton
                    accessibilityLabel={`Close tab ${entry.label}`}
                    hitSlop={4}
                    class="hidden h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-foreground/12 group-hover:flex group-focus:flex"
                    onPress={() => handleCloseRow(panel)}
                  >
                    <Icon icon={CloseIcon} size={11} tint={token("muted-foreground")} />
                  </BaseButton>
                </If>
              </View>
            );
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

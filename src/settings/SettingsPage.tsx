// Settings on a wide window, as the original shows them: a full page whose directory takes the main
// sidebar's place, with the chosen section beside it. The store's `settingsRoute` says where it
// stands, so any entry point lands on its section and closing it uncovers the workspace unchanged.

import { cleanup, computed, keymap, Scroll, signal, Text, token, View } from "nsh";

import { AitStoreContext, type AitStorePort } from "@/contracts";
import {
  activeConnectionLabel,
  AddHostMethodModal,
  changeDaemonSettings,
  HostStatusDot,
  orderHostsLocalFirst,
  useLocalDaemon,
} from "@/hosts";
import {
  ArrowLeftIcon,
  BellIcon,
  BotIcon,
  BoxesIcon,
  CodeXmlIcon,
  FolderGit2Icon,
  GaugeIcon,
  GlobeIcon,
  HardDriveIcon,
  Icon,
  type IconNode,
  InfoIcon,
  KeyboardIcon,
  MonitorSmartphoneIcon,
  NetworkIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  ReadingCanvas,
  ScrollEdgeFade,
  Select,
  SelectContent,
  SelectItem,
  SelectOption,
  SelectTrigger,
  SelectValue,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  SparklesIcon,
  SpringPress,
  SquareTerminalIcon,
  StethoscopeIcon,
  toast,
} from "@/ui";

import {
  APP_SETTINGS_SECTIONS,
  AppSettingsPageRouter,
  type AppSettingsSectionId,
} from "./AppSettingsPages";
import {
  HOST_SETTINGS_SECTIONS,
  HostSettingsPageRouter,
  type HostSettingsSectionId,
} from "./HostSettingsPages";
import { resolveInitialSettingsSelection, type SettingsSelection } from "./SettingsShell";
import { setSettingsPaneWidth } from "./settings-ui";

const APP_ICONS: Record<AppSettingsSectionId, IconNode> = {
  general: SettingsIcon,
  "online-service": GlobeIcon,
  appearance: PaletteIcon,
  layout: PanelsTopLeftIcon,
  editor: CodeXmlIcon,
  shortcuts: KeyboardIcon,
  notifications: BellIcon,
  permissions: ShieldIcon,
  devices: MonitorSmartphoneIcon,
  diagnostics: StethoscopeIcon,
  about: InfoIcon,
};

const HOST_ICONS: Record<HostSettingsSectionId, IconNode> = {
  host: ServerIcon,
  projects: FolderGit2Icon,
  connections: NetworkIcon,
  "access-rules": ShieldIcon,
  agents: BotIcon,
  metadata: SparklesIcon,
  workspaces: FolderGit2Icon,
  storage: HardDriveIcon,
  providers: BoxesIcon,
  usage: GaugeIcon,
  terminals: SquareTerminalIcon,
};

const ADD_HOST = "__add_host__";
const ENABLE_DAEMON = "__enable_daemon__";

const selectionOf = (store: AitStorePort) =>
  resolveInitialSettingsSelection(store.settingsRoute()?.section);

/** The Host the settings are about: the one asked for, else the selected one; a removed one gives way. */
const serverOf = (store: AitStorePort) =>
  [store.settingsRoute()?.serverId, store.activeServerId()].find((id) =>
    store.hosts().some((host) => host.id === id),
  ) ??
  store.hosts()[0]?.id ??
  "";

function sectionOf(selection: SettingsSelection) {
  return selection.scope === "app"
    ? {
        label: APP_SETTINGS_SECTIONS.find((s) => s.id === selection.section)!.label,
        icon: APP_ICONS[selection.section],
      }
    : {
        label: HOST_SETTINGS_SECTIONS.find((s) => s.id === selection.section)!.label,
        icon: HOST_ICONS[selection.section],
      };
}

/** The title and icon of the section on screen, for the frame's header. */
export const settingsSection = (store: AitStorePort) => sectionOf(selectionOf(store));

function NavRow(props: { icon: IconNode; label: string; selected?: boolean; onPress: () => void }) {
  return (
    <SpringPress
      compact
      accessibilityState={{ selected: props.selected === true }}
      onPress={() => props.onPress()}
      class={`min-h-[32px] flex-row items-center gap-2.5 rounded-lg px-2.5 py-1.5 ${
        props.selected ? "bg-ait-selected" : "hover:bg-ait-hover"
      }`}
    >
      <Icon
        icon={props.icon}
        size={16}
        tint={token(props.selected ? "foreground" : "muted-foreground")}
      />
      <Text
        class={`min-w-0 flex-1 truncate text-sm ${props.selected ? "text-foreground" : "text-muted-foreground"}`}
      >
        {props.label}
      </Text>
    </SpringPress>
  );
}

function GroupLabel(props: { text: string }) {
  return (
    <Text class="px-2.5 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">{props.text}</Text>
  );
}

/** Scopes the host sections to a Host: a quiet row on the sidebar's material, like the others. */
function HostSelect(props: { onAddHost: () => void }) {
  const store = AitStoreContext();
  const hosts = computed(() => orderHostsLocalFirst(store.hosts()));
  const daemon = useLocalDaemon();
  const value = () => serverOf(store);
  const connectionOf = (id: string) => {
    const host = hosts().find((one) => one.id === id);
    return host ? activeConnectionLabel(host, store.hostSnapshot(id)) : undefined;
  };
  const choose = (next: string | null) => {
    if (!next) return;
    if (next === ADD_HOST) return props.onAddHost();
    if (next === ENABLE_DAEMON) {
      void changeDaemonSettings({ enabled: true }).then(daemon.take, (error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    store.openSettings(store.settingsRoute()?.section, next);
  };

  return (
    <Select value={value() || null} placeholder="Select host" onValueChange={choose}>
      <SelectTrigger
        size="sm"
        variant="ghost"
        class="w-full"
        style={{
          borderWidth: 0,
          backgroundColor: "transparent",
          boxShadow: "none",
          minHeight: 32,
          paddingHorizontal: 10,
        }}
        accessibilityLabel="Host"
        leading={
          <View class="w-4 items-center">
            <HostStatusDot status={store.hostSnapshot(value())?.status} />
          </View>
        }
      >
        <SelectValue placeholder="Select host" />
      </SelectTrigger>
      <SelectContent
        minWidth={240}
        renderItem={(item) => <SelectOption item={item} description={connectionOf(item.value)} />}
      >
        <Each of={hosts()} key={(host) => host.id}>
          {(host) => <SelectItem value={host().id}>{host().name}</SelectItem>}
        </Each>
        <SelectItem value={ADD_HOST}>+ Add host</SelectItem>
        <If when={daemon.settings()?.enabled === false}>
          <SelectItem value={ENABLE_DAEMON}>Enable built-in daemon</SelectItem>
        </If>
      </SelectContent>
    </Select>
  );
}

/** The directory of settings, on the main sidebar's surface. */
export function SettingsNav() {
  const store = AitStoreContext();
  const addHostOpen = signal(false);
  const selection = computed(() => selectionOf(store));
  const isSelected = (section: string) => selection().section === section;
  const show = (section: string) => store.openSettings(section, store.settingsRoute()?.serverId);

  return (
    <View class="min-h-0 flex-1">
      <View class="px-2 pt-2">
        <NavRow icon={ArrowLeftIcon} label="Back" onPress={() => store.closeSettings()} />
      </View>
      <View class="relative min-h-0 flex-1">
        <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}>
          <View class="gap-0.5">
            <GroupLabel text="App" />
            <Each of={APP_SETTINGS_SECTIONS} key={(s) => s.id}>
              {(item) => (
                <NavRow
                  icon={APP_ICONS[item().id]}
                  label={item().label}
                  selected={isSelected(item().id)}
                  onPress={() => show(item().id)}
                />
              )}
            </Each>
            <GroupLabel text="Host" />
            <HostSelect onAddHost={() => addHostOpen.set(true)} />
            <Each of={HOST_SETTINGS_SECTIONS} key={(s) => s.id}>
              {(item) => (
                <NavRow
                  icon={HOST_ICONS[item().id]}
                  label={item().label}
                  selected={isSelected(item().id)}
                  onPress={() => show(item().id)}
                />
              )}
            </Each>
          </View>
        </Scroll>
        <ScrollEdgeFade edge="top" surfaceToken="ait-sidebar" />
        <ScrollEdgeFade edge="bottom" surfaceToken="ait-sidebar" />
      </View>
      <AddHostMethodModal
        open={addHostOpen()}
        onOpenChange={(open) => addHostOpen.set(open)}
        onHostAdded={(host) => store.openSettings(store.settingsRoute()?.section, host.id)}
      />
    </View>
  );
}

/** The chosen section. Escape goes back, unless a text field or an overlay takes it first. */
export function SettingsPage() {
  const store = AitStoreContext();
  const selection = computed(() => selectionOf(store));
  // A section starts at its top; another Host is the same section with other values.
  const key = computed(() => `${selection().scope}:${selection().section}`);

  const unbind = keymap.bind("escape", () => store.closeSettings(), { when: "notEditing" });
  cleanup(unbind);

  return (
    <ReadingCanvas class="relative min-h-0 flex-1">
      <Each of={[key()]} key={(one) => one}>
        {() => (
          <Scroll class="flex-1">
            <View
              class="w-full max-w-[720px] self-center px-6 pt-6 pb-8"
              onLayout={(event) => setSettingsPaneWidth(Math.round(event.bounds.size.width))}
            >
              <If when={selection().scope === "app"}>
                <AppSettingsPageRouter section={selection().section as AppSettingsSectionId} />
              </If>
              <If when={selection().scope === "host"}>
                <HostSettingsPageRouter
                  serverId={serverOf(store)}
                  section={selection().section as HostSettingsSectionId}
                />
              </If>
            </View>
          </Scroll>
        )}
      </Each>
      <ScrollEdgeFade edge="top" />
      <ScrollEdgeFade edge="bottom" />
    </ReadingCanvas>
  );
}

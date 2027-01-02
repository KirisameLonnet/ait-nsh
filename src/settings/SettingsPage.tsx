// Settings on a wide window, as the original shows them: a full page whose directory takes the main
// sidebar's place, with the chosen section beside it. The store's `settingsRoute` says where it
// stands, so any entry point lands on its section and closing it uncovers the workspace unchanged.

import {
  cleanup,
  computed,
  type JSX,
  keymap,
  platform,
  Scroll,
  type ScrollEvent,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";

import { AitStoreContext, type AitStorePort } from "@/contracts";
import {
  activeConnectionLabel,
  AddHostMethodModal,
  changeDaemonSettings,
  HostStatusDot,
  orderHostsLocalFirst,
  useLocalDaemon,
} from "@/hosts";
import { DESKTOP_TOKENS, designTokens, IS_APPLE_PLATFORM, PANE_ROW } from "@/theme";
import {
  ArrowLeftIcon,
  BellIcon,
  BotIcon,
  BoxesIcon,
  createScrollEdgeBounds,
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
  PlusIcon,
  ReadingCanvas,
  ScrollEdgeFade,
  scrollEdgeMask,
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
import {
  resolveInitialSettingsSelection,
  type SettingsSelection,
  visibleAppSettingsSections,
  visibleHostSettingsSections,
} from "./SettingsShell";
import { setSettingsPaneWidth } from "./settings-ui";

const APP_ICONS: Record<AppSettingsSectionId, IconNode> = {
  general: SettingsIcon,
  "online-service": GlobeIcon,
  appearance: PaletteIcon,
  layout: PanelsTopLeftIcon,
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

/** The Host the settings are about: the one asked for, else the selected one; a removed one gives way. */
const serverOf = (store: AitStorePort) =>
  [store.settingsRoute()?.serverId, store.activeServerId()].find((id) =>
    store.hosts().some((host) => host.id === id),
  ) ??
  store.hosts()[0]?.id ??
  "";

const activeHostOf = (store: AitStorePort) => {
  const id = serverOf(store);
  return store.hosts().find((host) => host.id === id);
};

const selectionOf = (store: AitStorePort) =>
  resolveInitialSettingsSelection(store.settingsRoute()?.section, {
    isDesktop: platform.desktop,
    hosts: store.hosts(),
    host: activeHostOf(store),
  });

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
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected === true }}
      onPress={() => props.onPress()}
      class={`flex-row items-center gap-2.5 rounded-lg ${
        props.selected ? PANE_ROW.selected : PANE_ROW.hover
      } ${PANE_ROW.pressed}`}
      style={{
        minHeight: designTokens().listRowMinHeight,
        paddingHorizontal: designTokens().listRowPaddingX,
        paddingVertical: designTokens().listRowPaddingY,
      }}
    >
      <Icon
        icon={props.icon}
        size={designTokens().iconSize.md}
        tint={token(props.selected ? "foreground" : "muted-foreground")}
      />
      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{props.label}</Text>
    </SpringPress>
  );
}

function GroupLabel(props: { text: string }) {
  return (
    <Text class="px-2.5 pt-3.5 pb-1 text-xs font-medium text-muted-foreground">{props.text}</Text>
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
        renderItem={(item) => (
          <SelectOption
            item={item}
            description={connectionOf(item.value)}
            leading={
              item.value === ADD_HOST ? (
                <Icon icon={PlusIcon} size={14} tint={token("muted-foreground")} />
              ) : undefined
            }
          />
        )}
      >
        <Each of={hosts()} key={(host) => host.id}>
          {(host) => <SelectItem value={host().id}>{host().name}</SelectItem>}
        </Each>
        <SelectItem value={ADD_HOST}>Add host</SelectItem>
        <If when={daemon.settings()?.enabled === false}>
          <SelectItem value={ENABLE_DAEMON}>Enable built-in daemon</SelectItem>
        </If>
      </SelectContent>
    </Select>
  );
}

/**
 * The directory of settings, on the main sidebar's surface and laid out as it is: the list runs
 * from the column's top to its bottom, and the title bar and Back float over it.
 */
export function SettingsNav(props: { readonly titleBar?: () => JSX.Element }) {
  const store = AitStoreContext();
  const daemon = useLocalDaemon();
  const addHostOpen = signal(false);
  const selection = computed(() => selectionOf(store));
  const hasHosts = computed(() => store.hosts().length > 0);
  const appSections = computed(() => visibleAppSettingsSections());
  const hostSections = computed(() => visibleHostSettingsSections(activeHostOf(store)));
  const isSelected = (section: string) => selection().section === section;
  const show = (section: string) => store.openSettings(section, store.settingsRoute()?.serverId);
  const enableBuiltInDaemon = () => {
    void changeDaemonSettings({ enabled: true }).then(daemon.take, (error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );
  };
  const floating = untracked(() => props.titleBar !== undefined);
  const headerHeight = signal(floating ? 84 : 40);
  const listHeight = signal(0);
  // A side that is scrolled to its end has nothing passing under it.
  const atTop = signal(true);
  const atBottom = signal(false);
  const onScroll = (event: ScrollEvent) => {
    atTop.set(event.offset.y <= 1);
    atBottom.set(event.offset.y + event.size.height >= event.contentSize.height - 1);
  };
  const BOTTOM_FADE = 12;

  return (
    <View
      class="relative min-h-0 flex-1"
      onLayout={(event) => listHeight.set(Math.round(event.bounds.size.height))}
    >
      <View
        class="min-h-0 flex-1"
        style={{
          maskImage: scrollEdgeMask(
            listHeight(),
            atTop() ? 0 : headerHeight(),
            atBottom() ? 0 : BOTTOM_FADE,
          ),
        }}
      >
        <Scroll
          scrollbar={false}
          class="flex-1"
          onScroll={onScroll}
          contentStyle={{ paddingHorizontal: 8, paddingTop: headerHeight(), paddingBottom: 12 }}
        >
          <View class="gap-0.5">
            <GroupLabel text="App" />
            <Each of={appSections()} key={(s) => s.id}>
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
            <If
              when={hasHosts()}
              else={
                <>
                  <NavRow
                    icon={PlusIcon}
                    label="Add host"
                    onPress={() => addHostOpen.set(true)}
                  />
                  <If when={daemon.settings()?.enabled === false}>
                    <NavRow
                      icon={ServerIcon}
                      label="Enable built-in daemon"
                      onPress={enableBuiltInDaemon}
                    />
                  </If>
                </>
              }
            >
              <HostSelect onAddHost={() => addHostOpen.set(true)} />
              <Each of={hostSections()} key={(s) => s.id}>
                {(item) => (
                  <NavRow
                    icon={HOST_ICONS[item().id]}
                    label={item().label}
                    selected={isSelected(item().id)}
                    onPress={() => show(item().id)}
                  />
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </View>
      <If when={!atTop()}>
        <ScrollEdgeFade edge="top" floating bare inset={headerHeight()} />
      </If>
      <If when={!atBottom()}>
        <ScrollEdgeFade edge="bottom" floating bare />
      </If>
      <View
        class="absolute top-0 right-0 left-0"
        style={{ zIndex: 20 }}
        onLayout={(event) => headerHeight.set(Math.round(event.bounds.size.height))}
      >
        {props.titleBar?.()}
        <View class="px-2 pt-2">
          <NavRow icon={ArrowLeftIcon} label="Back" onPress={() => store.closeSettings()} />
        </View>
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
  const key = computed(() => {
    const current = selection();
    return `${current.scope}:${current.section}`;
  });

  const unbind = keymap.bind("escape", () => store.closeSettings(), { when: "notEditing" });
  cleanup(unbind);

  return (
    <ReadingCanvas
      class="relative min-h-0 flex-1 overflow-hidden"
      style={{
        borderRadius: DESKTOP_TOKENS.windowPaneRadius,
        ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
      }}
    >
      <Each of={[key()]} key={(one) => one}>
        {() => {
          const scrollBounds = createScrollEdgeBounds();
          return (
            <View class="relative min-h-0 flex-1">
              <Scroll
                class="flex-1"
                onScroll={scrollBounds.onScroll}
                onLayout={scrollBounds.onLayout}
              >
                <View
                  class={`w-full self-center px-6 pt-6 pb-12 ${
                    selection().scope === "host" && selection().section === "usage"
                      ? "max-w-[1080px]"
                      : "max-w-[720px]"
                  }`}
                  onLayout={(event) => {
                    setSettingsPaneWidth(Math.round(event.bounds.size.width));
                    scrollBounds.onContentLayout(event);
                  }}
                >
                  <If when={selection().scope === "app"}>
                    <AppSettingsPageRouter section={(selection() as { section: AppSettingsSectionId }).section} />
                  </If>
                  <If when={selection().scope === "host"}>
                    <HostSettingsPageRouter
                      serverId={serverOf(store)}
                      section={(selection() as { section: HostSettingsSectionId }).section}
                    />
                  </If>
                </View>
              </Scroll>
              <ScrollEdgeFade edge="top" floating active={!scrollBounds.atTop()} />
              <ScrollEdgeFade edge="bottom" floating active={!scrollBounds.atBottom()} />
            </View>
          );
        }}
      </Each>
    </ReadingCanvas>
  );
}

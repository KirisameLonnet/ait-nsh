// What the app shows before it knows any Host: the ways to reach one, as the original's welcome.

import { appInfo, colorScheme, Image, openUrl, platform, Scroll, signal, Text, View } from "nsh";

import darkLockup from "../../resources/brand/lockup-stacked-dark.svg";
import lightLockup from "../../resources/brand/lockup-stacked.svg";

import { AitStoreContext, APP_SCOPE } from "@/contracts";
import { compactHeaderInset, isMobileLayout } from "@/theme";
import {
  Button,
  CloseIcon,
  ExternalLinkIcon,
  GlobeIcon,
  IconButton,
  type IconNode,
  Link2Icon,
  SettingsIcon,
  TerminalIcon,
  TitleBar,
} from "@/ui";

import { SettingsShell } from "../settings/SettingsShell";
import { type AddHostMethod, AddHostMethodModal } from "./AddHostModals";

const REPOSITORY_URL = "https://github.com/KirisameLonnet/ait-nsh";

export function NoHost() {
  const store = AitStoreContext();
  // Settings opened from here have no workspace to be a tab of: they cover the welcome screen.
  // Wide windows store them in `settingsRoute`; phones keep them as an app-scope panel.
  const settingsPanel = () =>
    store.openPanels(APP_SCOPE).findLast((one) => one.target.kind === "settings");
  const settings = () => store.settingsRoute() != null || settingsPanel() != null;
  const close = () => {
    if (store.settingsRoute() != null) {
      store.closeSettings();
      return;
    }
    const open = settingsPanel();
    if (open) store.closeWorkspacePanel(APP_SCOPE, open.panelId);
  };

  return (
    <View class="relative flex-1 bg-background">
      <If when={settings()} else={<WelcomeScreen />}>
        <View
          class="min-h-0 flex-1"
          style={{ paddingTop: isMobileLayout() ? compactHeaderInset() : platform.desktop ? 40 : 0 }}
        >
          <View class="flex-row items-center justify-end px-3">
            <IconButton icon={CloseIcon} accessibilityLabel="Close Settings" onPress={close} />
          </View>
          <SettingsShell />
        </View>
      </If>
      <If when={platform.desktop}>
        {/* Only the drag region: the welcome screen draws no bar and no line. */}
        <TitleBar class="absolute top-0 right-0 left-0 h-10 border-0 bg-transparent" style={{ borderBottomWidth: 0, backgroundColor: "transparent", boxShadow: "none" }} />
      </If>
    </View>
  );
}

function WelcomeScreen() {
  const store = AitStoreContext();
  const adding = signal(false);
  const method = signal<AddHostMethod>("direct-tcp");
  const add = (next: AddHostMethod) => {
    method.set(next);
    adding.set(true);
  };
  // Phones link to the project, where a computer's setup is described.
  const native = () => !platform.desktop && platform.os !== "web";
  const version = () => {
    const built = appInfo().version;
    return built == null ? "" : `v${built}`;
  };

  return (
    <View class="flex-1">
      <Scroll
        class="flex-1"
        contentStyle={{ flexGrow: 1, alignItems: "center", padding: 24, paddingTop: 40 }}
      >
        <View class="w-full flex-1 items-center justify-center">
          <Image
            src={colorScheme() === "dark" ? darkLockup : lightLockup}
            accessibilityLabel="AIT"
            style={{ width: 160, height: 160 }}
          />
          <View class="mb-12 items-center gap-2">
            <Text class="text-center text-base font-medium text-foreground">Welcome to Ait</Text>
            <Text class="text-center text-base text-muted-foreground">
              Connect your computer to get started
            </Text>
            <If when={native()}>
              <Button
                size="sm"
                variant="ghost"
                icon={ExternalLinkIcon}
                onPress={() => void openUrl(REPOSITORY_URL).catch(() => {})}
              >
                Ait on GitHub
              </Button>
            </If>
          </View>
          <View class="w-full max-w-[420px] gap-3">
            <WelcomeAction icon={Link2Icon} label="Direct connection" onPress={() => add("direct-tcp")} />
            <WelcomeAction icon={GlobeIcon} label="Online Service" primary onPress={() => add("account-relay")} />
            <If when={platform.desktop}>
              <WelcomeAction icon={TerminalIcon} label="Remote SSH" onPress={() => add("remote-ssh")} />
            </If>
          </View>
          <Button
            size="sm"
            variant="ghost"
            class="mt-6 self-center"
            icon={SettingsIcon}
            onPress={() =>
              // The app's own scope, whatever a past selection says.
              store.openWorkspaceTarget({ kind: "settings" }, "center", { workspaceId: APP_SCOPE, serverId: "" })
            }
          >
            Settings
          </Button>
        </View>
        <Text class="mt-6 text-center text-sm text-muted-foreground">{version()}</Text>
      </Scroll>
      <AddHostMethodModal
        open={adding()}
        initialMethod={method()}
        onOpenChange={(open) => adding.set(open)}
      />
    </View>
  );
}

function WelcomeAction(props: { icon: IconNode; label: string; primary?: boolean; onPress: () => void }) {
  return (
    <Button
      size="lg"
      variant={props.primary ? "default" : "outline"}
      pill={isMobileLayout()}
      icon={props.icon}
      class="w-full justify-center"
      style={{ height: 52, minHeight: 52, borderRadius: isMobileLayout() ? 999 : 12 }}
      onPress={props.onPress}
    >
      {props.label}
    </Button>
  );
}

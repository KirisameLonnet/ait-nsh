// What the app shows before it knows any Host: Welcome screen or, after signing in without an
// online host yet, the SignedInScreen waiting view.

import type { AccountNode } from "ait-client-core";
import { appInfo, colorScheme, effect, Image, linkedSignal, openUrl, platform, Scroll, signal, Text, token, View } from "nsh";

import darkLockup from "../../resources/brand/lockup-stacked-dark.svg";
import lightLockup from "../../resources/brand/lockup-stacked.svg";

import { AitStoreContext, APP_SCOPE } from "@/contracts";
import { compactHeaderInset, isMobileLayout } from "@/theme";
import {
  ArrowRightIcon,
  Button,
  CircleCheckIcon,
  CloseIcon,
  ExternalLinkIcon,
  GlobeIcon,
  Icon,
  IconButton,
  type IconNode,
  Link2Icon,
  SettingsIcon,
  TerminalIcon,
  TitleBar,
} from "@/ui";

import { AccountContext, signedIn, useAccount } from "../settings/account";
import { SettingsShell } from "../settings/SettingsShell";
import { type AddHostMethod, AddHostMethodModal } from "./AddHostModals";

const REPOSITORY_URL = "https://github.com/KirisameLonnet/ait-nsh";

export function NoHost() {
  const store = AitStoreContext();
  const accountPort = AccountContext();
  const account = useAccount(accountPort);
  // Signing out (or account auth state change) resets the "connect another way" override.
  const chooseAnotherWay = linkedSignal(() => {
    signedIn(account());
    return false;
  });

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

  const showSignedIn = () => signedIn(account()) && !chooseAnotherWay();

  return (
    <View class="relative flex-1 bg-background">
      <If
        when={settings()}
        else={
          <If
            when={showSignedIn()}
            else={
              <WelcomeScreen
                onSignedIn={() => chooseAnotherWay.set(false)}
              />
            }
          >
            <SignedInScreen onOtherConnection={() => chooseAnotherWay.set(true)} />
          </If>
        }
      >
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
        <TitleBar
          class="absolute top-0 right-0 left-0 h-10 border-0 bg-transparent"
          style={{ borderBottomWidth: 0, backgroundColor: "transparent", boxShadow: "none" }}
        />
      </If>
    </View>
  );
}

/** Confirms sign-in and waits for an account host to come online instead of dropping back to Welcome. */
export function SignedInScreen(props: { readonly onOtherConnection?: () => void }) {
  const store = AitStoreContext();
  const accountPort = AccountContext();
  const account = useAccount(accountPort);
  const isSignedIn = () => signedIn(account());
  const nodes = linkedSignal<readonly AccountNode[]>(() => {
    isSignedIn();
    return [];
  });

  effect(() => {
    if (!isSignedIn()) return;
    let active = true;
    void accountPort
      .nodes()
      .then((list) => {
        if (active) nodes.set(list);
      })
      .catch(() => {
        if (active) nodes.set([]);
      });
    return () => {
      active = false;
    };
  });

  const hostRows = () => nodes().filter((one) => !one.current);
  const onlineHost = () =>
    store.hosts().find((h) => store.hostSnapshot(h.id)?.status === "online") ?? null;

  return (
    <View class="flex-1" testID="signed-in-screen">
      <Scroll
        class="flex-1"
        contentStyle={{ flexGrow: 1, alignItems: "center", padding: 24, paddingTop: 40 }}
      >
        <View class="w-full max-w-[420px] flex-1 items-center justify-center gap-8">
          <Image
            src={colorScheme() === "dark" ? darkLockup : lightLockup}
            accessibilityLabel="AIT"
            style={{ width: 120, height: 120 }}
          />

          <View class="items-center gap-2">
            <View class="flex-row items-center gap-2">
              <Icon icon={CircleCheckIcon} size={20} tint={token("success")} />
              <Text class="text-lg font-medium text-foreground">You're signed in</Text>
            </View>
            <If when={account().userName}>
              {(name) => (
                <Text class="text-center text-sm text-muted-foreground">
                  Signed in as {name()}
                </Text>
              )}
            </If>
          </View>

          <View class="w-full gap-3 rounded-2xl bg-card p-4">
            <Text class="text-sm font-medium text-foreground">Your hosts</Text>
            <If
              when={hostRows().length > 0}
              else={
                <Text class="text-xs text-muted-foreground">
                  No host is on this account yet. Start Ait on a computer and sign in to the same
                  account, and it will appear here.
                </Text>
              }
            >
              <View class="gap-2">
                <Each of={hostRows()} key={(node) => node.nodeId}>
                  {(node) => (
                    <View class="flex-row items-center gap-2" testID={`signed-in-host-${node().nodeId}`}>
                      <View
                        class={
                          node().online
                            ? "size-1.5 rounded-full bg-success"
                            : "size-1.5 rounded-full bg-muted-foreground"
                        }
                      />
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                        {node().name}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {node().online ? "Online" : "Offline"}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>

          <View class="w-full gap-3">
            <Button
              size="lg"
              variant="default"
              icon={ArrowRightIcon}
              disabled={!onlineHost()}
              class="w-full justify-center"
              onPress={() => {
                const target = onlineHost();
                if (target) store.openSettings("overview", target.id);
              }}
            >
              Open projects
            </Button>
            <If when={!onlineHost()}>
              <Text class="text-center text-xs text-muted-foreground">
                Waiting for a host on your account to come online…
              </Text>
            </If>
            <If when={props.onOtherConnection}>
              {(onOther) => (
                <Button
                  size="sm"
                  variant="ghost"
                  class="self-center"
                  onPress={() => onOther()()}
                >
                  Connect another way
                </Button>
              )}
            </If>
            <Button
              size="sm"
              variant="ghost"
              class="self-center"
              icon={SettingsIcon}
              onPress={() =>
                store.openWorkspaceTarget({ kind: "settings" }, "center", {
                  workspaceId: APP_SCOPE,
                  serverId: "",
                })
              }
            >
              Settings
            </Button>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

function WelcomeScreen(props: { readonly onSignedIn?: () => void }) {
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
        onOpenChange={(open) => {
          adding.set(open);
          if (!open) props.onSignedIn?.();
        }}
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

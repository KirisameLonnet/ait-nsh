// Empty Home screen shown when hosts exist but no workspace is open.
// Matches upstream `open-project-screen.tsx` with four entry tiles, host errors, and community links.

import { colorScheme, horizontalSizeClass, Image, openUrl, Scroll, Text, token, View } from "nsh";

import darkLockup from "../../resources/brand/lockup-stacked-dark.svg";
import lightLockup from "../../resources/brand/lockup-stacked.svg";

import { AitStoreContext } from "@/contracts";
import { setImportSessionTarget, setNewProjectOpen } from "@/sidebar";
import { isMobileLayout } from "@/theme";
import {
  Button,
  CpuIcon,
  FolderOpenIcon,
  GlobeIcon,
  Icon,
  type IconNode,
  ImportIcon,
  SendIcon,
  StarIcon,
  UserIcon,
} from "@/ui";

const GITHUB_URL = "https://github.com/ait-app/ait";
const EMAIL_URL = "mailto:dong@necoex.com";
const HOMEPAGE_URL = "https://ait-app.com";

export function HomeScreen() {
  const store = AitStoreContext();
  const isCompact = () => isMobileLayout() || horizontalSizeClass() === "compact";

  const hostErrors = () =>
    store
      .hosts()
      .map((host) => ({
        id: host.id,
        name: host.name,
        error: store.hostSnapshot(host.id)?.errorMessage,
      }))
      .filter((entry): entry is { id: string; name: string; error: string } => Boolean(entry.error));

  const openProviders = () => {
    const serverId =
      store.activeServerId() ??
      store.hosts().find((h) => store.hostSnapshot(h.id)?.status === "online")?.id ??
      store.hosts()[0]?.id;
    store.openSettings("providers", serverId);
  };

  return (
    <View class="min-h-0 flex-1 bg-background" testID="home-screen">
      <Scroll
        class="flex-1"
        contentStyle={{
          flexGrow: 1,
          alignItems: "center",
          justifyContent: isCompact() ? "flex-start" : "center",
          paddingHorizontal: 24,
          paddingVertical: isCompact() ? 32 : 40,
        }}
      >
        <View class="w-full max-w-[480px] flex-1 items-center justify-center gap-6">
          <Image
            src={colorScheme() === "dark" ? darkLockup : lightLockup}
            accessibilityLabel="AIT"
            style={{ width: 96, height: 96 }}
          />

          <If when={hostErrors().length > 0}>
            <View class="w-full items-center gap-1.5">
              <Each of={hostErrors()} key={(entry) => entry.id}>
                {(entry) => (
                  <Text class="text-center text-xs text-destructive" accessibilityLiveRegion="polite">
                    {entry().name}: {entry().error}
                  </Text>
                )}
              </Each>
            </View>
          </If>

          <View
            class={
              isCompact()
                ? "w-full flex-col gap-3"
                : "w-full flex-row flex-wrap items-stretch gap-3"
            }
          >
            <HomeTile
              icon={FolderOpenIcon}
              accent
              compact={isCompact()}
              title="Add a project"
              description="Open a folder on your machine"
              testID="home-add-project"
              onPress={() => setNewProjectOpen(true)}
            />
            <HomeTile
              icon={ImportIcon}
              compact={isCompact()}
              title="Import session"
              description="Open a Claude Code, Codex or other session you started in a terminal"
              testID="home-import-session"
              onPress={() => setImportSessionTarget({})}
            />
            <HomeTile
              icon={CpuIcon}
              compact={isCompact()}
              title="Setup providers"
              description="Configure Claude Code, Codex, and more"
              testID="home-setup-providers"
              onPress={openProviders}
            />
            <HomeTile
              icon={UserIcon}
              compact={isCompact()}
              title="Sign in"
              description="Manage your online service account in Settings"
              testID="home-sign-in"
              onPress={() => store.openSettings("online-service")}
            />
          </View>
        </View>

        <View class="mt-8 flex-row items-center justify-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={StarIcon}
            onPress={() => void openUrl(GITHUB_URL).catch(() => {})}
          >
            Star
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={SendIcon}
            onPress={() => void openUrl(EMAIL_URL).catch(() => {})}
          >
            Email
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={GlobeIcon}
            onPress={() => void openUrl(HOMEPAGE_URL).catch(() => {})}
          >
            Homepage
          </Button>
        </View>
      </Scroll>
    </View>
  );
}

function HomeTile(props: {
  readonly icon: IconNode;
  readonly accent?: boolean;
  readonly compact: boolean;
  readonly title: string;
  readonly description: string;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={() => props.onPress()}
      class="gap-3 rounded-2xl bg-muted/50 p-4 hover:bg-foreground/6 active:bg-ait-selected"
      style={props.compact ? { width: "100%" } : { width: 234, minHeight: 128 }}
    >
      <Icon
        icon={props.icon}
        size={20}
        tint={props.accent ? token("primary") : token("muted-foreground")}
      />
      <View class="gap-1">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <Text class="text-xs leading-[18px] text-muted-foreground">{props.description}</Text>
      </View>
    </View>
  );
}

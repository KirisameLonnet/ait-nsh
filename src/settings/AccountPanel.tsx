// The account panel of Settings and of "Add Host": sign in with the browser, choose the center,
// and what a signed-in account can do. Behaviour of the original `account-host-panel.tsx`.

import { computed, effect, linkedSignal, openUrl, signal, Text, token, View } from "nsh";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  ExternalLinkIcon,
  Input,
  RotateCwIcon,
  Spinner,
} from "@/ui";

import {
  ChoiceSelect,
  isNarrow,
  SettingsAction,
  SettingsChoiceRow,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
  settingsCardPadX,
} from "./settings-ui";
import { steadyLink } from "./steady";

import {
  AccountContext,
  type AccountInfo,
  accountInfo,
  centerChoice,
  deleteAccount,
  errorText,
  LOGIN_PORTAL,
  signedIn,
  signIn,
  useAccount,
} from "./account";

export const NO_KEY_STORE =
  "No system keyring is available. You will need to sign in again after closing the app. On Linux, check your system keyring.";

const SERVICE_ENTRY_OPTIONS = [
  { value: "auto", label: "Automatic" },
  { value: "cn", label: "Mainland China" },
  { value: "global", label: "Global" },
  { value: "custom", label: "Custom URL" },
] as const;

export interface AccountPanelProps {
  /** A sign-in started here succeeded. */
  readonly onSignedIn?: () => void;
  /** Leaves the dialog the panel is in. */
  readonly onCancel?: () => void;
  /** Also shows the account's information, deletion and the login portal. */
  readonly details?: boolean;
}

export function AccountPanel(props: AccountPanelProps) {
  const port = AccountContext();
  const view = useAccount(port);
  const working = signal(false);
  const failure = signal<string | null>(null);
  const notice = signal<string | null>(null);
  const confirmingDelete = signal(false);
  const waiting = () => view().phase === "signingIn";
  const busy = () => working() || waiting();

  const run = async (action: () => Promise<unknown>) => {
    if (working()) return;
    working.set(true);
    failure.set(null);
    notice.set(null);
    try {
      await action();
    } catch (error) {
      failure.set(errorText(error));
    } finally {
      working.set(false);
    }
  };

  const kind = linkedSignal(() => view().center?.kind ?? "auto");
  const savedUrl = computed(() => {
    const center = view().center;
    return center?.kind === "custom" ? center.url : "";
  });
  const url = linkedSignal(() => savedUrl());
  const saveCustom = () => port.setCenter(centerChoice("custom", url()));
  const chooseKind = (next: string) => {
    kind.set(next as "auto" | "cn" | "global" | "custom");
    if (next !== "custom" && next !== (view().center?.kind ?? "auto")) {
      void run(() => port.setCenter(centerChoice(next, "")));
    }
  };

  let started = false;
  const startSignIn = () => {
    started = true;
    void run(async () => {
      if (kind() === "custom" && url().trim() !== savedUrl()) await saveCustom();
      await signIn(port);
    });
  };
  effect(() => {
    // Read before the flag: the effect must follow the view from its first run.
    const done = signedIn(view());
    if (started && done) {
      started = false;
      // Closing the dialog writes its state: not from inside this run.
      queueMicrotask(() => props.onSignedIn?.());
    }
  });

  const info = signal<AccountInfo | null>(null);
  const infoFailed = signal(false);
  const identity = computed(() => (props.details ? view().userName ?? null : null));
  const online = computed(() => view().phase === "online");
  const link = steadyLink(online, () => view().userName ?? null);
  const loadInfo = async () => {
    const owner = identity();
    try {
      const next = await accountInfo(port);
      if (identity() !== owner) return;
      info.set(next);
      infoFailed.set(false);
    } catch {
      // What was read before still holds; only a page with nothing to show says so.
      if (identity() === owner && info() == null) infoFailed.set(true);
    }
  };
  effect(() => {
    online();
    const owner = identity();
    queueMicrotask(() => (owner == null ? info.set(null) : void loadInfo()));
  });

  const proStatus = (expiresAt: string | null) => {
    if (expiresAt === null) return { active: true as const, hint: "No end date" };
    const end = Date.parse(expiresAt);
    if (end > Date.now()) {
      return { active: true as const, hint: `Ends ${new Date(end).toLocaleDateString()}` };
    }
    return {
      active: false as const,
      hint: "Activate Pro to keep several hosts online at once and receive push notifications.",
    };
  };

  const statusText = () =>
    link() === "up" ? "Online" : view().phase === "failed" ? "Disconnected" : "Connecting…";

  const renderRefreshButton = () => (
    <Button
      size="sm"
      variant="ghost"
      icon={RotateCwIcon}
      disabled={busy()}
      accessibilityLabel="Refresh"
      onPress={() => void run(loadInfo)}
    >
      Refresh
    </Button>
  );

  const renderCustomUrlRow = () => (
    <View class="min-h-[52px] justify-center gap-1.5 py-2.5">
      <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <View class="min-w-[140px] flex-1 gap-0.5">
          <Text class="text-sm font-medium text-foreground">Service URL</Text>
          <If when={signedIn(view())}>
            <Text class="text-xs text-muted-foreground">
              Takes effect the next time you sign in.
            </Text>
          </If>
        </View>
        <View
          class={
            isNarrow()
              ? "w-full flex-row items-center gap-2"
              : "w-[280px] flex-row items-center gap-2"
          }
        >
          <View class="flex-1">
            <Input
              size="sm"
              testID="account-center"
              accessibilityLabel="Service URL"
              value={url()}
              placeholder="https://your-server.example/api"
              onValueChange={(next) => url.set(next)}
            />
          </View>
          <Button
            size="sm"
            variant={isNarrow() ? "ghost" : "outline"}
            disabled={busy() || !url().trim() || url().trim() === savedUrl()}
            onPress={() => void run(saveCustom)}
          >
            Save
          </Button>
        </View>
      </View>
    </View>
  );

  const renderDialogService = () => (
    <View class="gap-2">
      <If when={!isNarrow()}>
        <Text class="text-xs font-medium text-muted-foreground">Service entry</Text>
      </If>
      <ChoiceSelect
        title={isNarrow() ? "Service entry" : undefined}
        label="Service entry"
        placeholder="Service entry"
        value={kind()}
        options={SERVICE_ENTRY_OPTIONS}
        onChange={(next) => chooseKind(next)}
      />
      <If when={kind() === "custom"}>
        <View class="gap-1.5">
          <View class="flex-row items-center gap-2">
            <View class="flex-1">
              <Input
                size="sm"
                testID="account-center"
                accessibilityLabel="Service URL"
                value={url()}
                placeholder="https://your-server.example/api"
                onValueChange={(next) => url.set(next)}
              />
            </View>
            <Button
              size="sm"
              variant={isNarrow() ? "ghost" : "outline"}
              disabled={busy() || !url().trim() || url().trim() === savedUrl()}
              onPress={() => void run(saveCustom)}
            >
              Save
            </Button>
          </View>
          <If when={signedIn(view())}>
            <Text class="text-xs text-muted-foreground">
              A custom service choice takes effect the next time you sign in.
            </Text>
          </If>
        </View>
      </If>
    </View>
  );

  const message = () => failure() ?? view().error?.message ?? null;

  const renderDeleteDialog = () => (
    <AlertDialog
      open={confirmingDelete()}
      onOpenChange={(open) => confirmingDelete.set(open)}
      onAction={(id) => {
        if (id !== "confirm-delete") return;
        void run(async () => {
          if (!(await deleteAccount(port))) {
            notice.set(
              "Finish deleting your account in the browser. You will be signed out here once you confirm.",
            );
          }
        });
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete your account?</AlertDialogTitle>
          <AlertDialogDescription>
            Your account will be deleted and you will be signed out. Connected hosts will lose
            access to the online service. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction id="confirm-delete" role="destructive">
            Delete account
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (props.details) {
    return (
      <SettingsPageBody testID="account-panel">
        <If when={view().credentialPersistenceUnavailable}>
          <Text class={`${settingsCardPadX()} text-xs text-warning`}>{NO_KEY_STORE}</Text>
        </If>

        <If
          when={signedIn(view())}
          else={
            <SettingsGroup title="Account">
              <SettingsRow
                title="Sign in"
                description={
                  waiting()
                    ? "Waiting for browser sign-in…"
                    : "Sign in to access computers connected to your online service."
                }
                wrapDescription
                trailing={
                  <If
                    when={waiting()}
                    else={
                      <Button
                        size="sm"
                        icon={ExternalLinkIcon}
                        disabled={busy() || (kind() === "custom" && !url().trim())}
                        onPress={startSignIn}
                      >
                        Sign in / Register
                      </Button>
                    }
                  >
                    <View class="flex-row items-center gap-2">
                      <Spinner tint={token("muted-foreground")} />
                      <Button
                        size="sm"
                        variant="ghost"
                        accessibilityLabel="Cancel sign-in"
                        onPress={() => port.cancelLogin()}
                      >
                        Cancel
                      </Button>
                    </View>
                  </If>
                }
              />

              <SettingsChoiceRow
                title="Service entry"
                value={kind()}
                options={SERVICE_ENTRY_OPTIONS}
                onChange={(next) => chooseKind(next)}
              />

              <If when={kind() === "custom"}>{renderCustomUrlRow()}</If>
            </SettingsGroup>
          }
        >
          <SettingsPageBody>
            <SettingsGroup title="Account" action={renderRefreshButton()}>
              <SettingsRow
                title={view().userName ?? ""}
                badge={
                  <Badge size="sm" class={link() === "up" ? "text-success" : undefined}>
                    {statusText()}
                  </Badge>
                }
                trailing={
                  <Button
                    size="sm"
                    variant={isNarrow() ? "ghost" : "outline"}
                    disabled={busy()}
                    onPress={() => void run(() => port.logout())}
                  >
                    Sign out
                  </Button>
                }
              />
            </SettingsGroup>

            <SettingsGroup title="Service">
              <SettingsChoiceRow
                title="Service entry"
                value={kind()}
                options={SERVICE_ENTRY_OPTIONS}
                onChange={(next) => chooseKind(next)}
              />
              <If when={kind() === "custom"}>{renderCustomUrlRow()}</If>
              <If when={view().centerUrl}>
                {(center) => (
                  <SettingsRow
                    title="Current endpoint"
                    trailing={
                      <Text class="text-xs text-muted-foreground">{center()}</Text>
                    }
                  />
                )}
              </If>
            </SettingsGroup>

            <SettingsGroup title="Account information">
              <SettingsRow
                title="Login name"
                trailing={
                  <Text class="text-xs text-muted-foreground">{info()?.loginName ?? "—"}</Text>
                }
              />
              <If
                when={info()}
                else={
                  <SettingsRow
                    title="Pro"
                    trailing={<Text class="text-xs text-muted-foreground">—</Text>}
                  />
                }
              >
                {(known) => {
                  const status = proStatus(known().expiresAt);
                  return (
                    <SettingsRow
                      title="Pro"
                      description={status.hint}
                      wrapDescription
                      trailing={
                        <If when={status.active} else={<Badge size="sm">Inactive</Badge>}>
                          <Badge size="sm" class="text-success">
                            Active
                          </Badge>
                        </If>
                      }
                    />
                  );
                }}
              </If>
              <SettingsRow
                title="Unified login portal"
                description="Open the unified login page in your system's default browser."
                wrapDescription
                trailing={
                  <Button
                    size="sm"
                    variant={isNarrow() ? "ghost" : "outline"}
                    icon={ExternalLinkIcon}
                    accessibilityLabel="Open unified login portal in browser"
                    onPress={() => void run(() => openUrl(LOGIN_PORTAL))}
                  >
                    Open in browser
                  </Button>
                }
              />
              <If when={infoFailed()}>
                <View class="pb-2.5">
                  <Text class="text-xs text-destructive">
                    Could not load account information. Use Refresh to try again.
                  </Text>
                </View>
              </If>
            </SettingsGroup>

            <If when={notice()}>
              {(text) => (
                <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>{text()}</Text>
              )}
            </If>
            <If when={message()}>
              {(text) => (
                <Text class={`${settingsCardPadX()} text-xs text-destructive`}>{text()}</Text>
              )}
            </If>

            {/* Alone at the bottom, well away from Sign out: it cannot be undone. */}
            <SettingsGroup title="Danger zone">
              <SettingsRow
                title="Account deletion"
                description="Disconnects all hosts and permanently removes your account."
                wrapDescription
                trailing={
                  <SettingsAction
                    label="Delete account"
                    destructive
                    disabled={busy()}
                    onPress={() => confirmingDelete.set(true)}
                  />
                }
              />
            </SettingsGroup>
          </SettingsPageBody>
        </If>

        <If when={!signedIn(view()) && notice()}>
          <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>{notice()}</Text>
        </If>
        <If when={!signedIn(view()) && message()}>
          <Text class={`${settingsCardPadX()} text-xs text-destructive`}>{message()}</Text>
        </If>

        {renderDeleteDialog()}
      </SettingsPageBody>
    );
  }

  return (
    <View class="gap-5" testID="account-panel">
      <If when={view().credentialPersistenceUnavailable}>
        <Text class="text-xs text-warning">{NO_KEY_STORE}</Text>
      </If>

      <If
        when={signedIn(view())}
        else={
          <View class="gap-4">
            <Text class="text-xs text-muted-foreground">
              Sign in to access computers connected to your online service.
            </Text>
            {renderDialogService()}
            <View class="flex-row items-center justify-end gap-2">
              <If when={waiting()}>
                <Spinner tint={token("muted-foreground")} />
                <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                  Waiting for browser sign-in…
                </Text>
                <Button
                  size="sm"
                  variant="ghost"
                  accessibilityLabel="Cancel sign-in"
                  onPress={() => port.cancelLogin()}
                >
                  Cancel
                </Button>
              </If>
              <If when={!waiting() && props.onCancel}>
                <Button size="sm" variant="ghost" onPress={() => props.onCancel?.()}>
                  Cancel
                </Button>
              </If>
              <If when={!waiting()}>
                <Button
                  size="sm"
                  icon={ExternalLinkIcon}
                  disabled={busy() || (kind() === "custom" && !url().trim())}
                  onPress={startSignIn}
                >
                  Sign in / Register
                </Button>
              </If>
            </View>
          </View>
        }
      >
        <View class="gap-5">
          <View class="flex-row items-center gap-2">
            <Text class="line-clamp-1 min-w-0 shrink text-sm font-medium text-foreground">
              {view().userName ?? ""}
            </Text>
            <Text class={`flex-1 text-xs ${link() === "up" ? "text-success" : "text-muted-foreground"}`}>
              {statusText()}
            </Text>
            {renderRefreshButton()}
            <Button
              size="sm"
              variant={isNarrow() ? "ghost" : "outline"}
              disabled={busy()}
              onPress={() => void run(() => port.logout())}
            >
              Sign out
            </Button>
          </View>

          {renderDialogService()}

          <If when={view().centerUrl}>
            {(center) => (
              <Text class="text-xs text-muted-foreground">
                Current endpoint: {center()}
              </Text>
            )}
          </If>
        </View>
      </If>

      <If when={notice()}>
        {(text) => <Text class="text-xs text-muted-foreground">{text()}</Text>}
      </If>
      <If when={message()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>

      {renderDeleteDialog()}
    </View>
  );
}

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
  Button,
  Input,
  Spinner,
} from "@/ui";

import { ChoiceSelect, isNarrow } from "./settings-ui";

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

  const kind = linkedSignal(() => view().center.kind);
  const savedUrl = computed(() => {
    const center = view().center;
    return center.kind === "custom" ? center.url : "";
  });
  const url = linkedSignal(() => savedUrl());
  const saveCustom = () => port.setCenter(centerChoice("custom", url()));
  const chooseKind = (next: string) => {
    kind.set(next as "auto" | "cn" | "global" | "custom");
    if (next !== "custom" && next !== view().center.kind) {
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
  const loadInfo = async () => {
    const owner = identity();
    try {
      const next = await accountInfo(port);
      if (identity() !== owner) return;
      info.set(next);
      infoFailed.set(false);
    } catch {
      if (identity() !== owner) return;
      info.set(null);
      infoFailed.set(true);
    }
  };
  effect(() => {
    online();
    const owner = identity();
    queueMicrotask(() => (owner == null ? info.set(null) : void loadInfo()));
  });

  const proText = (expiresAt: string | null) => {
    if (expiresAt === null) return "Active · No end date";
    const end = Date.parse(expiresAt);
    return end > Date.now() ? `Active · Ends ${new Date(end).toLocaleDateString()}` : "Expired";
  };

  const service = () => (
    <View class="gap-2">
      <If when={!isNarrow()}>
        <Text class="text-xs font-medium text-muted-foreground">Service entry</Text>
      </If>
      <ChoiceSelect
        title={isNarrow() ? "Service entry" : undefined}
        label="Service entry"
        placeholder="Service entry"
        value={kind()}
        options={[
          { value: "auto", label: "Automatic" },
          { value: "cn", label: "Mainland China" },
          { value: "global", label: "Global" },
          { value: "custom", label: "Custom URL" },
        ]}
        onChange={(next) => chooseKind(next)}
      />
      <If when={kind() === "custom"}>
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
      </If>
    </View>
  );

  const message = () => failure() ?? view().error?.message ?? null;

  return (
    <View class="gap-4" testID="account-panel">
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
            {service()}
            <View class="flex-row items-center justify-end gap-2">
              <If when={waiting()}>
                <Spinner tint={token("muted-foreground")} />
                <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                  Waiting for browser sign-in…
                </Text>
                <Button size="sm" variant="ghost" onPress={() => port.cancelLogin()}>
                  Cancel sign-in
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
        <View class="gap-4">
          <View class="flex-row items-center gap-2">
            <Text class="line-clamp-1 min-w-0 shrink text-sm font-medium text-foreground">
              {view().userName ?? ""}
            </Text>
            <Text class={`flex-1 text-xs ${online() ? "text-success" : "text-muted-foreground"}`}>
              {online() ? "Online" : view().phase === "failed" ? "Disconnected" : "Connecting…"}
            </Text>
            <Button size="sm" variant="ghost" disabled={busy()} onPress={() => void run(loadInfo)}>
              Refresh
            </Button>
            <Button size="sm" variant={isNarrow() ? "ghost" : "outline"} disabled={busy()} onPress={() => void run(() => port.logout())}>
              Sign out
            </Button>
          </View>
          {service()}
          <If when={view().centerUrl}>
            {(center) => (
              <Text class="text-xs text-muted-foreground">
                Current endpoint: {center()}
              </Text>
            )}
          </If>
          <If when={props.details}>
            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">
                Login name: {info()?.loginName ?? "—"}
              </Text>
              <If when={info()}>
                {(known) => (
                  <Text class="text-xs text-muted-foreground">Pro: {proText(known().expiresAt)}</Text>
                )}
              </If>
              <If when={infoFailed()}>
                <Text class="text-xs text-destructive">
                  Could not load account information. Use Refresh to try again.
                </Text>
              </If>
            </View>
          </If>
          <If when={props.details}>
            <View class="flex-row justify-end">
              <Button
                size="sm"
                variant="ghost"
                onPress={() => void run(() => openUrl(LOGIN_PORTAL))}
              >
                Login portal
              </Button>
            </View>
          </If>
        </View>
      </If>

      <If when={notice()}>
        {(text) => <Text class="text-xs text-muted-foreground">{text()}</Text>}
      </If>
      <If when={message()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>

      {/* Alone at the bottom, well away from Sign out: it cannot be undone. */}
      <If when={props.details && signedIn(view())}>
        <View class="mt-8 flex-row">
          <Button
            size="sm"
            variant="destructive"
            disabled={busy()}
            onPress={() => confirmingDelete.set(true)}
          >
            Delete account
          </Button>
        </View>
      </If>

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
    </View>
  );
}

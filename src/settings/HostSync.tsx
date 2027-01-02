// The "Online Service sync" row of a host's connections.

import { cleanup, effect, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { AccountContext, errorText, signedIn, useAccount } from "./account";
import {
  HostRequestContext,
  publicationStatus,
  type Publication,
  publishes,
  startSync,
  stopSync,
} from "./host-sync";
import { steadyLink } from "./steady";

const REFRESH_MS = 5_000;

export function HostSync(props: { readonly serverId: string; readonly name: string; readonly online: boolean }) {
  const account = AccountContext();
  const request = HostRequestContext();
  const view = useAccount(account);
  const publication = signal<Publication | null>(null);
  const busy = signal(false);
  const failure = signal<string | null>(null);
  const unread = signal<string | null>(null);

  const load = async () => {
    const serverId = props.serverId;
    try {
      const next = await publicationStatus(request, serverId);
      if (serverId !== props.serverId) return;
      publication.set(next);
      unread.set(null);
    } catch (error) {
      if (serverId === props.serverId) unread.set(errorText(error));
    }
  };
  // What is known of a host stays on screen while its connection comes back.
  let shown = "";
  effect(() => {
    const serverId = props.serverId;
    const ready = props.online && serverId !== "";
    const changed = serverId !== shown;
    shown = serverId;
    queueMicrotask(() => {
      if (changed) {
        publication.set(null);
        failure.set(null);
        unread.set(null);
      }
      if (ready) void load();
    });
    if (!ready) return;
    // The daemon pushes nothing about its publication.
    const timer = setInterval(() => {
      if (!busy()) void load();
    }, REFRESH_MS);
    cleanup(() => clearInterval(timer));
  });

  const enabled = () => {
    const known = publication();
    return known != null && publishes(known);
  };
  const host = steadyLink(() => props.online, () => props.serverId);
  const sync = steadyLink(
    () => publication()?.hub.status.online === true,
    () => `${props.serverId} ${enabled()}`,
  );
  const reads = steadyLink(() => unread() == null, () => props.serverId);
  const status = () => {
    const known = publication();
    if (!props.online && (known == null || host() === "down")) return "Host disconnected";
    if (known == null) return "Checking…";
    if (!known.management?.autonomous) return "Update the host";
    if (reads() === "down") return "Unknown";
    if (!enabled()) return "Offline";
    if (sync() === "up") return "Online";
    return sync() === "down" ? "Not connected. Retrying…" : "Connecting…";
  };
  // An error shows with the state it explains, not while a short drop is being made up for.
  const problem = () => {
    if (failure() != null) return failure();
    if (publication() == null || reads() === "down") return unread();
    return sync() === "up" ? null : (publication()?.hub.status.error ?? null);
  };
  const toggle = async () => {
    const serverId = props.serverId;
    const name = props.name;
    busy.set(true);
    failure.set(null);
    try {
      const next = enabled()
        ? await stopSync(request, serverId)
        : await startSync(account, request, serverId, name);
      if (serverId === props.serverId) publication.set(next);
    } catch (error) {
      if (serverId === props.serverId) failure.set(errorText(error));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View class="gap-1 py-3.5">
      <View class="flex-row items-center gap-3">
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-sm font-medium text-foreground">Online Service sync</Text>
          <Text class="text-xs text-muted-foreground">
            {!enabled() && !signedIn(view()) ? "Sign in under Online Service first" : status()}
          </Text>
        </View>
        <Button
          size="sm"
          variant="outline"
          disabled={
            busy() ||
            !props.online ||
            publication()?.management?.autonomous !== true ||
            (!enabled() && !signedIn(view()))
          }
          onPress={() => void toggle()}
        >
          {busy() ? "Syncing…" : enabled() ? "Stop syncing" : "Sync computer"}
        </Button>
      </View>
      <If when={problem()}>
        {(text) => <Text class="text-xs text-destructive">{text()}</Text>}
      </If>
    </View>
  );
}

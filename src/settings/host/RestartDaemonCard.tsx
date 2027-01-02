// Restarting a connected Host's daemon (`server.restart.request`), from the original app's danger
// zone. Shown only to who has the whole Host.

import { computed, effect, signal } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button } from "@/ui";

import { SettingsGroup, SettingsRow } from "../settings-ui";
import { ConfirmDialog, WriteProblem } from "./common";
import { createWriter, useHostSettingsPort } from "./state";

export function RestartDaemonCard(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const port = useHostSettingsPort();
  const name = computed(() => store.hosts().find((one) => one.id === props.serverId)?.name ?? "");
  const online = computed(() => port.host(props.serverId).online);
  const writer = createWriter();
  const asking = signal<{ readonly serverId: string; readonly name: string } | null>(null);
  // Sent, then seen to go away: the restart is over when the Host is back.
  const phase = signal<"idle" | "sent" | "away">("idle");
  effect(() => {
    const up = online();
    const current = phase();
    if (current === "sent" && !up) phase.set("away");
    if (current === "away" && up) phase.set("idle");
  });
  const restarting = () => writer.busy() || phase() !== "idle";
  const restart = (serverId: string) =>
    void writer.run("Error", async () => {
      await port.restartDaemon(serverId);
      phase.set("sent");
    });

  return (
    <If
      when={
        port.host(props.serverId).wholeHost &&
        (restarting() ||
          writer.problem() !== null ||
          port.supports(props.serverId, "server.restart.request"))
      }
    >
      <SettingsGroup title="Daemon">
        <SettingsRow
          title="Restart daemon"
          description="Restarts the daemon process. The app will reconnect automatically."
          wrapDescription
          trailing={
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel="Restart daemon"
              disabled={restarting() || !online()}
              onPress={() => asking.set({ serverId: props.serverId, name: name() })}
            >
              {restarting() ? "Restarting..." : "Restart"}
            </Button>
          }
        />
        <WriteProblem problem={writer.problem()} onReload={() => writer.clear()} />
      </SettingsGroup>
      <ConfirmDialog
        open={asking() !== null}
        title={`Restart ${asking()?.name ?? ""}`}
        message="This will restart the daemon. Agents running on it will keep going; the app will reconnect automatically."
        confirm="Restart"
        onConfirm={() => {
          const target = asking();
          asking.set(null);
          if (target) restart(target.serverId);
        }}
        onClose={() => asking.set(null)}
      />
    </If>
  );
}

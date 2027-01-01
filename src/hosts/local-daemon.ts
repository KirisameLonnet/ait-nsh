// This machine's daemon as the views see it: the desktop host's status, kept live.

import { DesktopHost, type DaemonSettings, type DaemonStatus } from "ait-desktop-host";
import { cleanup, signal } from "nsh";

export type { DaemonSettings, DaemonStatus };

/** The part of the desktop host the views use; a test passes its own. */
export type DaemonPort = Pick<
  typeof DesktopHost,
  "isSupported" | "status" | "onStatus" | "settings" | "setSettings" | "start" | "stop" | "restart" | "readLog"
>;

let port: DaemonPort = DesktopHost;

export function setDaemonPort(next: DaemonPort): () => void {
  const previous = port;
  port = next;
  return () => {
    port = previous;
  };
}

export const daemonPort = (): DaemonPort => port;

/** Call inside a component: the subscription ends with it. */
export function useLocalDaemon() {
  const used = port;
  const supported = used.isSupported();
  const status = signal<DaemonStatus | null>(supported ? used.status() : null);
  const settings = signal<DaemonSettings | null>(supported ? used.settings() : null);
  const take = (next: DaemonStatus) => {
    status.set(next);
    settings.set(used.settings());
  };
  if (supported) cleanup(used.onStatus(take));
  return { port: used, supported, status, settings, take };
}

/** Saves one change on top of the saved settings. */
export function changeDaemonSettings(patch: Partial<DaemonSettings>): Promise<DaemonStatus> {
  return port.setSettings({ ...port.settings(), ...patch });
}

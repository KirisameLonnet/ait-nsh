// The daemon card against a daemon port that only records what it is asked.

import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { type DaemonPort, type DaemonSettings, type DaemonStatus, setDaemonPort } from "./local-daemon";
import { LocalDaemonCard } from "./LocalDaemonCard";

initThemeBus(BUILTIN_THEME_PRESETS);

const asked = signal<readonly string[]>([]);
const note = (what: string) => asked.update((list) => [...list, what]);

let settings: DaemonSettings = { enabled: true, listen: "127.0.0.1:0", keepRunningAfterQuit: false, binaryPath: null };
let status: DaemonStatus = {
  phase: "running",
  serverId: "s1",
  pid: 41,
  listen: "127.0.0.1:5000",
  version: "1.0.0",
  startedAtMs: 7,
  dataDir: "/data",
  reattached: true,
  upgradeWaiting: false,
  owned: false,
  failure: null,
};

const port: DaemonPort = {
  isSupported: () => true,
  locateBinary: async () => null,
  status: () => status,
  onStatus: () => () => {},
  settings: () => settings,
  setSettings: async (next) => {
    settings = next;
    note(`settings ${next.enabled} ${next.keepRunningAfterQuit} ${next.listen}`);
    return status;
  },
  start: async () => {
    note("start");
    status = { ...status, phase: "running", pid: 42, startedAtMs: 8 };
    return status;
  },
  stop: async (seen) => {
    note(`stop ${seen.pid} ${seen.startedAtMs}`);
    throw new Error("the running daemon is managed by another application and will not be stopped");
  },
  restart: async (seen) => {
    note(`restart ${seen.pid}`);
    status = {
      ...status,
      phase: "failed",
      pid: null,
      startedAtMs: null,
      failure: { code: "exited", message: "aitd ended by itself", logTail: "panic in the log" },
    };
    return status;
  },
  readLog: async () => "a line of daemon.log",
};
setDaemonPort(port);

mount(() => (
  <View class="flex-1 bg-background">
    <Text>{`asked: ${asked().join("; ")}`}</Text>
    <LocalDaemonCard />
  </View>
));

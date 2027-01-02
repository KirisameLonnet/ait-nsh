// The account screens and the microphone against fakes: no center, no real microphone.

import type { AccountNode, AccountView } from "ait-client-core";
import type { MicrophonePermission } from "ait-voice-pcm";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { MicrophoneContext, type MicrophonePort } from "@/voice/microphone";

import { AccountContext, type AccountPort } from "./account";
import { AccountDevices } from "./AccountDevices";
import { AccountPanel } from "./AccountPanel";
import { MicrophonePermissionRow, MicrophoneTestCard } from "./Microphone";

initThemeBus(BUILTIN_THEME_PRESETS);

const signedOut: AccountView = {
  phase: "signedOut",
  center: { kind: "auto" },
  centerUrl: null,
  userName: null,
  deviceVerified: false,
  credentialPersistenceUnavailable: true,
  error: null,
};
const listeners = new Set<(view: AccountView) => void>();
let current = signedOut;
const calls = signal<string[]>([]);
const asked = (call: string) => calls.update((list) => [...list, call]);

function take(patch: Partial<AccountView>) {
  current = { ...current, ...patch };
  for (const listener of listeners) listener(current);
}

let nodes: unknown = [
  { nodeId: "12345678-abcd-ef00-1111-222233334444", name: "This computer", platform: "linux", online: true, current: true },
  { nodeId: "b", name: "Old phone", platform: "ios", online: false, current: false },
];
const modeSig = signal<"normal" | "partial" | "no-remove">("normal");

const partialPort = {
  view: () => ({ userName: "Partial" }),
  onChange: () => () => {},
} as unknown as AccountPort;

const noRemovePort = {
  view: () => ({ phase: "online", userName: "Ada", center: { kind: "auto" }, centerUrl: null, deviceVerified: true, credentialPersistenceUnavailable: false, error: null }),
  onChange: () => () => {},
  nodes: async () => [{ nodeId: "other-1", name: "Spare tablet", platform: "android", online: false, current: false }],
} as unknown as AccountPort;

const port: AccountPort = {
  view: () => current,
  onChange: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  setCenter: async (center) => {
    asked(`center ${center.kind}`);
    take({ center });
  },
  beginLoopbackLogin: async () => {
    asked("begin");
    take({ phase: "signingIn", error: null });
    return { url: "http://127.0.0.1:1/authorize", expiresAtMs: 0 };
  },
  beginLogin: async () => {
    throw new Error("a desktop listens on loopback");
  },
  completeLogin: async () => {},
  cancelLogin: () => {
    asked("cancel");
    take({ phase: "signedOut" });
  },
  logout: async () => {
    asked("logout");
    take(signedOut);
  },
  nodes: async () => nodes as AccountNode[],
  removeNode: async (nodeId) => {
    asked(`remove ${nodeId}`);
    if (Array.isArray(nodes)) {
      nodes = nodes.filter((node) => (node as Partial<AccountNode>)?.nodeId !== nodeId);
    }
  },
  request: async (method, path) => {
    asked(`${method} ${path}`);
    if (method === "DELETE") {
      throw Object.assign(new Error("Confirm in the browser."), { code: "browser_confirmation_required" });
    }
    return { email: "ada@example.invalid", expires_at: null };
  },
};

let permission: MicrophonePermission = "undetermined";
const microphone: MicrophonePort = {
  isSupported: () => true,
  permission: async () => permission,
  requestPermission: async () => (permission = permission === "denied" ? "denied" : "granted"),
  test: () => {
    asked("microphone open");
    return { view: () => ({ level: 0.125, failure: null }), stop: () => asked("microphone released") };
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <If
        when={modeSig() === "normal"}
        else={
          <AccountContext.Provider value={modeSig() === "partial" ? partialPort : noRemovePort}>
            <View class="flex-1 gap-3 bg-background p-4">
              <AccountDevices />
              <Text onPress={() => modeSig.set("no-remove")}>no-remove account</Text>
            </View>
          </AccountContext.Provider>
        }
      >
        <AccountContext.Provider value={port}>
          <MicrophoneContext.Provider value={microphone}>
            <View class="flex-1 gap-3 bg-background p-4">
              <AccountPanel details />
              <AccountDevices />
              <MicrophonePermissionRow />
              <MicrophoneTestCard />
              <View class="flex-row flex-wrap gap-2">
                <Text onPress={() => take({ phase: "online", userName: "Ada", centerUrl: "http://127.0.0.1:1/api" })}>
                  browser returns
                </Text>
                <Text onPress={() => take({ phase: "signedOut", error: { code: "authing_unavailable", message: "The sign-in service is temporarily unavailable.", retryable: false } })}>
                  browser refuses
                </Text>
                <Text onPress={() => (permission = "denied")}>deny microphone</Text>
                <Text
                  onPress={() => {
                    nodes = [
                      null,
                      { current: true },
                      { current: false, name: "Mystery" },
                      { current: false, nodeId: "c", name: "No platform", platform: undefined },
                    ];
                  }}
                >
                  malformed devices
                </Text>
                <Text onPress={() => modeSig.set("partial")}>partial account</Text>
                <Text onPress={() => modeSig.set("no-remove")}>no-remove account</Text>
              </View>
              <Text>calls: {calls().join(" | ")}</Text>
            </View>
          </MicrophoneContext.Provider>
        </AccountContext.Provider>
      </If>
    )}
  </Window>
));

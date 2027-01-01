// Test harness for `ShareResourceSheet`, `SharedWithMePage`, and `AppearanceCard`.

import { mount, signal, Text, View } from "nsh";

import { AitStoreContext, createMockAitStore, type HostProfile } from "@/contracts";
import {
  createHostAppearanceStore,
  type HostAppearanceStorage,
  setHostAppearanceStore,
} from "@/settings/host/appearance";
import { AppearanceCard } from "@/settings/host/AppearanceCard";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";
import { Button } from "@/ui";

import type { ShareGroup, ShareResourceTarget, ShareSetting, SharingPort } from "./port";
import { SharedWithMePage } from "./SharedWithMePage";
import { ShareResourceSheet } from "./ShareResourceSheet";
import { createSharedHostPrefsStore, setSharedHostPrefsStore } from "./state";
import { SharingPortContext } from "./port";

initThemeBus(BUILTIN_THEME_PRESETS);

const GROUP_ID = "22222222-2222-4222-8222-222222222222";
const SHARE_ID = "00000000-0000-4000-8000-000000000001";
const TOKEN = "b".repeat(64);
const CENTER = "https://hub.ait-app.com/api";

const logSig = signal<readonly string[]>([]);
const record = (line: string) => logSig.update((lines) => [...lines, line]);

const world = {
  online: true,
  isGuest: false,
  signedIn: true,
  failLoad: null as string | null,
  failWrite: null as string | null,
  failStorage: false,
  shares: [] as ShareSetting[],
  groups: [
    { groupId: GROUP_ID, name: "Core Team", status: "active", myRole: "admin" },
  ] as ShareGroup[],
};

const memStorage = new Map<string, string>();
const storageAdapter: HostAppearanceStorage = {
  getItem: async (key) => memStorage.get(key) ?? null,
  setItem: async (key, value) => {
    if (world.failStorage) throw new Error("storage full");
    memStorage.set(key, value);
    record(`storage ${key}=${value}`);
  },
};

setHostAppearanceStore(createHostAppearanceStore(storageAdapter));
setSharedHostPrefsStore(createSharedHostPrefsStore(storageAdapter));

const port: SharingPort = {
  host: () => ({
    online: world.online,
    isGuest: world.isGuest,
    supportsSharing: world.online,
  }),
  account: () => ({
    signedIn: world.signedIn,
    centerUrl: world.signedIn ? CENTER : null,
    userName: world.signedIn ? "alice" : null,
  }),
  listShares: async () => {
    record("listShares");
    if (world.failLoad) {
      throw Object.assign(new Error(`load failed: ${world.failLoad}`), { code: world.failLoad });
    }
    return { shares: world.shares, groups: world.groups, verifiedClients: true };
  },
  listGroups: async () => world.groups,
  setShare: async (_serverId, input) => {
    record(`setShare ${input.audience} ${typeof input.permission === "string" ? input.permission : "custom"}`);
    if (world.failWrite) {
      throw Object.assign(new Error("write failed"), { code: world.failWrite });
    }
    const next: ShareSetting = {
      settingId: input.groupId ?? SHARE_ID,
      shareId: SHARE_ID,
      resourceKind: input.resourceKind,
      resourceKey: input.resourceKey,
      groupId: input.groupId ?? null,
      permission: input.permission,
      audience: input.audience,
      recipients: input.recipients ?? [],
      displayName: input.displayName ?? null,
      projectName: input.projectName ?? null,
      state: "accepted",
      missingRecipients: [],
    };
    world.shares = [
      ...world.shares.filter((one) => (one.groupId ?? undefined) !== input.groupId),
      next,
    ];
    return next;
  },
  removeShare: async (_serverId, input) => {
    record(`removeShare ${input.groupId ?? "people"}`);
    if (world.failWrite) {
      throw Object.assign(new Error("remove failed"), { code: world.failWrite });
    }
    world.shares = world.shares.filter((one) => (one.groupId ?? undefined) !== input.groupId);
    return { removed: true };
  },
  listTasks: async () => [],
  submitTask: async () => ({ id: "t1" }),
  createInvitation: async (center, shareId, recipient) => {
    record(`createInvitation ${shareId} ${recipient}`);
    if (world.failWrite) {
      throw Object.assign(new Error("invite failed"), { code: world.failWrite });
    }
    return `${center.replace(/\/+$/, "").replace(/\/api$/, "")}/dash/share-invite#${TOKEN}`;
  },
  soleRecipient: async () => null,
};

const mock = createMockAitStore();
const baseHosts: HostProfile[] = [
  {
    id: "s1",
    name: "Owner Mac",
    isLocal: false,
    preferredKind: "directTcp",
    endpoints: [{ id: "e1", kind: "directTcp", label: "Direct", active: true }],
  },
  {
    id: "shared:s2",
    name: "Bob's Studio",
    isLocal: false,
    preferredKind: "shared",
    endpoints: [{ id: "e2", kind: "shared", label: "Shared", active: true }],
    shareGrants: [
      { shareId: SHARE_ID, center: CENTER, scope: "workspace", readonly: true },
    ],
  },
];
const store = {
  ...mock,
  hosts: () => baseHosts,
  hostSnapshot: (id: string) => ({
    serverId: id,
    status: "online" as const,
    features: mock.hostSnapshot(id)?.features ?? {
      workspaceNotepad: false,
      hostQueue: false,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: false,
      terminalProfiles: false,
      scripts: false,
    },
  }),
};

const SCENARIOS: Record<string, () => void> = {
  ready: () => {
    world.online = true;
    world.isGuest = false;
    world.signedIn = true;
    world.failLoad = null;
    world.failWrite = null;
    world.failStorage = false;
    world.shares = [];
  },
  seeded: () => {
    SCENARIOS.ready!();
    world.shares = [
      {
        settingId: SHARE_ID,
        shareId: SHARE_ID,
        resourceKind: "workspace",
        resourceKey: "w1",
        groupId: null,
        permission: "viewer",
        audience: "people",
        recipients: [],
        displayName: "Main Workspace",
        projectName: "Demo",
        state: "accepted",
        missingRecipients: [],
      },
    ];
  },
  offline: () => {
    SCENARIOS.ready!();
    world.online = false;
  },
  guest: () => {
    SCENARIOS.ready!();
    world.isGuest = true;
  },
  unsupported: () => {
    SCENARIOS.ready!();
    world.failLoad = "not_implemented";
  },
  lost: () => {
    SCENARIOS.ready!();
    world.failWrite = "core_connection_lost";
  },
  storageFail: () => {
    SCENARIOS.ready!();
    world.failStorage = true;
  },
};

const WORKSPACE_TARGET: ShareResourceTarget = {
  serverId: "s1",
  resourceKind: "workspace",
  resourceKey: "w1",
  displayName: "Main Workspace",
  projectName: "Demo",
};

function Fixture() {
  const view = signal<"sheet" | "page" | "appearance" | null>(null);
  return (
    <View class="gap-2 p-2">
      <View class="flex-row flex-wrap gap-1">
        <Each of={Object.keys(SCENARIOS)}>
          {(name) => (
            <Button size="sm" onPress={() => SCENARIOS[name()]!()}>
              {`scenario ${name()}`}
            </Button>
          )}
        </Each>
        <Button size="sm" onPress={() => view.set("sheet")}>view sheet</Button>
        <Button size="sm" onPress={() => view.set("page")}>view page</Button>
        <Button size="sm" onPress={() => view.set("appearance")}>view appearance</Button>
      </View>
      <Text accessibilityLabel="log">{logSig().join("\n")}</Text>
      <ShareResourceSheet
        open={view() === "sheet"}
        target={WORKSPACE_TARGET}
        onClose={() => view.set(null)}
      />
      <If when={view() === "page"}>
        <SharedWithMePage />
      </If>
      <If when={view() === "appearance"}>
        <AppearanceCard serverId="s1" />
      </If>
    </View>
  );
}

mount(() => (
  <AitStoreContext.Provider value={store}>
    <SharingPortContext.Provider value={port}>
      <Fixture />
    </SharingPortContext.Provider>
  </AitStoreContext.Provider>
));

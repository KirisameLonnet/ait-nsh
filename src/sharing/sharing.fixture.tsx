// Reactive test harness for sharing views, HostSharingSheet, TaskInbox, DeviceLimit,
// AppearanceCard, HostBadgeChip, HostColorDot, and guest entry-point hiding.

import { cleanup, computed, mount, signal, Text, UrlScheme, View } from "nsh";
import { AlertDialog } from "nsh/base";

import {
  AitStoreContext,
  createMockAitStore,
  type HostProfile,
  type SharedGrant,
} from "@/contracts";
import { HostBadgeChip, HostColorDot, setActiveSharedAccount, visibleHosts } from "@/hosts";
import {
  createHostAppearanceStore,
  type HostAppearanceStorage,
  setHostAppearanceStore,
} from "@/settings/host/appearance";
import { AppearanceCard } from "@/settings/host/AppearanceCard";
import { HostAccessRulesSettingsPage } from "@/settings/host/AccessRulesPage";
import { HostConnectionsSettingsPage } from "@/settings/host/ConnectionsPage";
import { HostOverviewSettingsPage } from "@/settings/host/OverviewPage";
import { type HostSettingsPort, HostSettingsPortContext } from "@/contracts/host-settings";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";
import { Button } from "@/ui";

import type {
  ShareGroup,
  ShareRecentDevice,
  ShareResourceTarget,
  ShareSetting,
  ShareTask,
  SharingPort,
} from "./port";
import { SharedWithMePage } from "./SharedWithMePage";
import { HostSharingSheet, ShareResourceSheet } from "./ShareResourceSheet";
import { createSharedHostPrefsStore, setSharedHostPrefsStore } from "./state";
import { SharingPortContext } from "./port";

initThemeBus(BUILTIN_THEME_PRESETS);

const GROUP_ID = "22222222-2222-4222-8222-222222222222";
const SHARE_ID = "00000000-0000-4000-8000-000000000001";
const SHARE_ID_NODE = "00000000-0000-4000-8000-000000000002";
const RECIPIENT_ID = "11111111-1111-4111-8111-111111111111";
const DEVICE_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = "b".repeat(64);
const CENTER = "https://hub.ait-app.com/api";

const logSig = signal<readonly string[]>([]);
const record = (line: string) => logSig.update((lines) => [...lines, line]);

const onlineSig = signal(true);
const isGuestSig = signal(false);
const signedInSig = signal(true);
const accountIdSig = signal<string | null>("acct-1");
const latencySig = signal(12);
const failLoadSig = signal<string | null>(null);
const failWriteSig = signal<string | null>(null);
const failInviteSig = signal<string | null>(null);
const failStorageSig = signal(false);
const sharesSig = signal<ShareSetting[]>([]);
const tasksSig = signal<ShareTask[]>([]);
const devicesSig = signal<ShareRecentDevice[]>([]);
const soleRecipientSig = signal<string | null>(null);
const groups: ShareGroup[] = [
  { groupId: GROUP_ID, name: "Core Team", status: "active", myRole: "admin" },
];

const memStorage = new Map<string, string>();
const storageAdapter: HostAppearanceStorage = {
  getItem: async (key) => memStorage.get(key) ?? null,
  setItem: async (key, value) => {
    if (failStorageSig()) throw new Error("storage full");
    memStorage.set(key, value);
    record(`storage ${key}=${value}`);
  },
};

setHostAppearanceStore(createHostAppearanceStore(storageAdapter));
setSharedHostPrefsStore(createSharedHostPrefsStore(storageAdapter));
setActiveSharedAccount({ centerUrl: CENTER, accountId: "acct-1" });

const bobRoleSig = signal("viewer");
const failSendSig = signal<string | null>(null);
const dansRoleSig = signal("collaborator");
const grant = (
  resourceKind: SharedGrant["resourceKind"],
  resourceKey: string,
  displayName: string,
  role?: string,
): SharedGrant => ({
  resourceKind,
  resourceKey,
  displayName,
  role,
  canSendMessage: role === "collaborator",
  allows: role === "collaborator" ? ["agent.message.send.request"] : [],
});

const baseHosts = (latency: number, ownerIsGuest: boolean): HostProfile[] => [
  {
    id: "s1",
    name: "Owner Mac",
    isLocal: false,
    preferredKind: ownerIsGuest ? "shared" : "directTcp",
    sharePermission: ownerIsGuest ? "view" : undefined,
    endpoints: [{ id: "e1", kind: "directTcp", label: "Direct", active: true, latencyMs: latency }],
  },
  {
    id: "shared:s2",
    name: "Bob's Studio",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "view",
    share: grant("workspace", "w9", "Bob's app", bobRoleSig()),
    endpoints: [{ id: "e2", kind: "shared", label: "Shared", active: true }],
  },
  {
    id: "shared:s3",
    name: "Carol's Lab",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "edit",
    share: grant("node", "", "Carol's Lab", "submitter"),
    endpoints: [{ id: "e3", kind: "shared", label: "Shared", active: true }],
  },
  {
    id: "shared:s4",
    name: "Unknown Host",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "view",
    share: grant("workspace", "w8", "Unknown Host"),
    endpoints: [{ id: "e4", kind: "shared", label: "Shared", active: true }],
  },
  {
    id: "shared:s5",
    name: "Dan's Mac",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: dansRoleSig() === "viewer" ? "view" : "edit",
    share: grant("agent", "agent-7", "Fix the build", dansRoleSig()),
    endpoints: [{ id: "e5", kind: "shared", label: "Shared", active: true }],
  },
];

const hostsSig = signal<HostProfile[]>(baseHosts(12, false));

const row = (seqStart: number, kind: "user" | "assistant" | "other", text: string) => ({
  seqStart,
  kind,
  text,
});

const port: SharingPort = {
  sharedTimeline: async (_serverId, agentId, before) => {
    record(`sharedTimeline ${agentId}${before ? ` before=${before.seq}` : ""}`);
    return {
      epoch: "e",
      reset: false,
      hasOlder: !before,
      startCursor: { epoch: "e", seq: before ? 1 : 5 },
      running: false,
      entries: before
        ? [row(1, "user", "An older question")]
        : [
            {
              ...row(5, "user", "Why does the build fail?"),
              author: { kind: "owner" as const },
            },
            row(6, "other", "hidden tool output"),
            row(7, "assistant", "A missing file."),
          ],
    };
  },
  sendShared: async (_serverId, agentId, text, messageId) => {
    record(`sendShared ${agentId} ${text} ${messageId}`);
    const err = failSendSig();
    if (err) {
      throw Object.assign(new Error("send failed"), { code: err });
    }
  },
  host: (serverId) => {
    if (serverId.startsWith("shared:")) {
      const h = hostsSig().find((one) => one.id === serverId);
      return {
        online: onlineSig(),
        isGuest: true,
        sharePermission: h?.sharePermission ?? null,
        supportsSharing: false,
        supportsTasks: onlineSig(),
      };
    }
    // The real port reads the host list, which every heartbeat replaces.
    hostsSig();
    return {
      online: onlineSig(),
      isGuest: isGuestSig(),
      sharePermission: isGuestSig() ? "view" : null,
      supportsSharing: onlineSig(),
      supportsTasks: onlineSig(),
    };
  },
  account: () => ({
    signedIn: signedInSig(),
    centerUrl: signedInSig() ? CENTER : null,
    userName: signedInSig() ? "alice" : null,
    accountId: signedInSig() ? accountIdSig() : null,
  }),
  listShares: async () => {
    record("listShares");
    const err = failLoadSig();
    if (err) {
      throw Object.assign(new Error(`load failed: ${err}`), { code: err });
    }
    return {
      shares: sharesSig(),
      groups,
      verifiedClients: true,
      recentDevices: devicesSig(),
    };
  },
  listGroups: async () => groups,
  setShare: async (_serverId, input) => {
    // Reject wrong resourceKey for node shares just like aitd (`share.rs:196`).
    if (input.resourceKind === "node" && input.resourceKey !== "") {
      throw new Error("Node shares must use an empty resourceKey.");
    }
    record(
      `setShare ${input.resourceKind}:${input.resourceKey} ${input.audience} ${
        typeof input.permission === "string" ? input.permission : "custom"
      }${input.requiredDeviceId !== undefined ? ` device=${input.requiredDeviceId ?? "null"}` : ""}${
        input.recipients?.length ? ` recipients=${input.recipients.join("+")}` : ""
      }`,
    );
    const err = failWriteSig();
    if (err) {
      throw Object.assign(new Error("write failed"), { code: err });
    }
    const next: ShareSetting = {
      settingId: input.groupId ?? (input.resourceKind === "node" ? SHARE_ID_NODE : SHARE_ID),
      shareId: input.resourceKind === "node" ? SHARE_ID_NODE : SHARE_ID,
      resourceKind: input.resourceKind,
      resourceKey: input.resourceKey,
      groupId: input.groupId ?? null,
      permission: input.permission,
      requiredDeviceId: input.requiredDeviceId ?? null,
      audience: input.audience,
      recipients: input.recipients ?? [],
      displayName: input.displayName ?? null,
      projectName: input.projectName ?? null,
      state: "accepted",
      missingRecipients: [],
    };
    sharesSig.update((cur) => [
      ...cur.filter(
        (one) =>
          !(
            one.resourceKind === input.resourceKind &&
            one.resourceKey === input.resourceKey &&
            (one.groupId ?? undefined) === input.groupId
          ),
      ),
      next,
    ]);
    return next;
  },
  removeShare: async (_serverId, input) => {
    if (input.resourceKind === "node" && input.resourceKey !== "") {
      throw new Error("Node shares must use an empty resourceKey.");
    }
    record(`removeShare ${input.resourceKind}:${input.resourceKey} ${input.groupId ?? "people"}`);
    const err = failWriteSig();
    if (err) {
      throw Object.assign(new Error("remove failed"), { code: err });
    }
    sharesSig.update((cur) =>
      cur.filter(
        (one) =>
          !(
            one.resourceKind === input.resourceKind &&
            one.resourceKey === input.resourceKey &&
            (one.groupId ?? undefined) === input.groupId
          ),
      ),
    );
    return { removed: true };
  },
  listTasks: async () => {
    record("listTasks");
    return tasksSig();
  },
  submitTask: async (_serverId, input) => {
    record(`submitTask ${input.provider} ${input.prompt}`);
    const err = failWriteSig();
    if (err) {
      throw Object.assign(new Error("task failed"), { code: err });
    }
    return { id: "task-new" };
  },
  createInvitation: async (center, shareId, recipient) => {
    record(`createInvitation ${shareId} ${recipient}`);
    const err = failInviteSig() ?? failWriteSig();
    if (err) {
      throw Object.assign(new Error("invite failed"), { code: err });
    }
    return `${center.replace(/\/+$/, "").replace(/\/api$/, "")}/dash/share-invite#${TOKEN}`;
  },
  soleRecipient: async () => {
    record("soleRecipient");
    return soleRecipientSig();
  },
};

const mock = createMockAitStore();
const store = {
  ...mock,
  hosts: () => hostsSig(),
  hostSnapshot: (id: string) => ({
    serverId: id,
    status: onlineSig() ? ("online" as const) : ("offline" as const),
    latencyMs: latencySig(),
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

const hostSettingsPort = {
  host: () => ({ online: onlineSig(), wholeHost: !isGuestSig() }),
  supports: () => true,
  onConfigChanged: () => () => {},
  config: async () => ({}),
  patchConfig: async () => ({}),
  accessRules: async () => ({ rules: [], recentDenials: [] }),
  setAccessRules: async () => ({ rules: [], recentDenials: [] }),
  shares: async () => ({ shares: [], groups: [], verifiedClients: true, recentDevices: [] }),
  storage: async () => ({ totalBytes: 0, workspaces: [] }),
  scanStorage: async () => ({ totalBytes: 0, workspaces: [] }),
  compactStorage: async () => ({ outcomes: [] }),
  doctorStorage: async () => ({ outcomes: [] }),
  workspaces: () => [],
  archiveWorkspace: async () => {},
  restartDaemon: async () => {},
} as unknown as HostSettingsPort; // The pages under test only read these.

const SCENARIOS: Record<string, () => void> = {
  ready: () => {
    onlineSig.set(true);
    isGuestSig.set(false);
    signedInSig.set(true);
    accountIdSig.set("acct-1");
    setActiveSharedAccount({ centerUrl: CENTER, accountId: "acct-1" });
    failLoadSig.set(null);
    failWriteSig.set(null);
    failInviteSig.set(null);
    failStorageSig.set(false);
    failSendSig.set(null);
    sharesSig.set([]);
    tasksSig.set([{ id: "t-1", title: "Existing task", status: "done", createdAt: "2027-01-01T00:00:00Z" }]);
    devicesSig.set([]);
    soleRecipientSig.set(null);
    bobRoleSig.set("viewer");
    dansRoleSig.set("collaborator");
    hostsSig.set(baseHosts(12, false));
  },
  seeded: () => {
    SCENARIOS.ready!();
    soleRecipientSig.set(RECIPIENT_ID);
    devicesSig.set([
      {
        shareId: SHARE_ID,
        userId: RECIPIENT_ID,
        deviceId: DEVICE_ID,
        displayName: "Alice",
        deviceName: "Work Laptop",
        lastSeenAt: "2027-01-01T00:00:00Z",
      },
    ]);
    sharesSig.set([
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
    ]);
  },
  seededNode: () => {
    SCENARIOS.ready!();
    sharesSig.set([
      {
        settingId: SHARE_ID_NODE,
        shareId: SHARE_ID_NODE,
        resourceKind: "node",
        resourceKey: "",
        groupId: null,
        permission: "viewer",
        audience: "people",
        recipients: [],
        displayName: "Owner Mac",
        state: "accepted",
        missingRecipients: [],
      },
    ]);
  },
  grouped: () => {
    SCENARIOS.seeded!();
    sharesSig.update((list) =>
      list.map((one) => ({ ...one, audience: "group" as const, groupId: GROUP_ID, recipients: ["u-a", "u-b"] })),
    );
  },
  customRole: () => {
    SCENARIOS.seeded!();
    bobRoleSig.set("custom");
    dansRoleSig.set("viewer");
    hostsSig.set(baseHosts(12, false));
  },
  offline: () => {
    SCENARIOS.ready!();
    onlineSig.set(false);
    // As the core: no role without a handshake.
    bobRoleSig.set("");
    dansRoleSig.set("");
    hostsSig.set(baseHosts(12, false));
  },
  guest: () => {
    SCENARIOS.ready!();
    isGuestSig.set(true);
    hostsSig.set(baseHosts(12, true));
  },
  unsupported: () => {
    SCENARIOS.ready!();
    failLoadSig.set("not_implemented");
  },
  lost: () => {
    SCENARIOS.ready!();
    failWriteSig.set("core_connection_lost");
  },
  inviteOffline: () => {
    SCENARIOS.ready!();
    failInviteSig.set("core_offline");
  },
  storageFail: () => {
    SCENARIOS.ready!();
    failStorageSig.set(true);
  },
};

const WORKSPACE_TARGET: ShareResourceTarget = {
  serverId: "s1",
  resourceKind: "workspace",
  resourceKey: "w1",
  displayName: "Main Workspace",
  projectName: "Demo",
};

// Events from outside the views arrive as URLs: an open sheet covers every button behind it.
const ACTIONS: Record<string, () => void> = {
  heartbeat: () => {
    latencySig.update((n) => n + 5);
    hostsSig.set(baseHosts(latencySig(), isGuestSig()));
  },
  clearShares: () => sharesSig.set([]),
  recover: () => {
    failWriteSig.set(null);
    failInviteSig.set(null);
    failLoadSig.set(null);
    onlineSig.set(true);
  },
  failLoad: () => failLoadSig.set("core_connection_lost"),
  switchAccount: () => {
    accountIdSig.set("acct-2");
    setActiveSharedAccount({ centerUrl: CENTER, accountId: "acct-2" });
  },
  goOffline: () => onlineSig.set(false),
  goOnline: () => onlineSig.set(true),
  accountUnknown: () => accountIdSig.set(""),
  dropRecipient: () =>
    sharesSig.update((list) => list.map((one) => ({ ...one, recipients: ["u-a"] }))),
  demoteDan: () => {
    dansRoleSig.set("viewer");
    hostsSig.set(baseHosts(12, false));
  },
  revokeDan: () => hostsSig.update((list) => list.filter((one) => one.id !== "shared:s5")),
  sendLost: () => failSendSig.set("core_connection_lost"),
  sendRefused: () => failSendSig.set("host_rejected"),
  sendWorks: () => failSendSig.set(null),
  // While the next confirmation is open, the share goes away and a reconnect reloads the sheet.
  staleOnConfirm: () => {
    const show = AlertDialog.show;
    AlertDialog.show = (options) => {
      AlertDialog.show = show;
      // Written after this run, in two steps: the sheet has to see the disconnect and the return.
      queueMicrotask(() => {
        sharesSig.set([]);
        onlineSig.set(false);
        queueMicrotask(() => onlineSig.set(true));
      });
      return show(options);
    };
  },
};
function Fixture() {
  cleanup(UrlScheme.on("open", ({ url }) => ACTIONS[url.slice(url.lastIndexOf("/") + 1)]?.()));
  const view = signal<
    "sheet" | "hostSheet" | "page" | "appearance" | "hostOverview" | "hostConnections" | "hostAccessRules" | null
  >(null);
  const visibleHostNames = computed(() =>
    visibleHosts(hostsSig(), { centerUrl: CENTER, accountId: accountIdSig() })
      .map((h) => h.name)
      .join(", "),
  );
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
        <Button size="sm" onPress={() => view.set("hostSheet")}>view hostSheet</Button>
        <Button size="sm" onPress={() => view.set("page")}>view page</Button>
        <Button size="sm" onPress={() => view.set("appearance")}>view appearance</Button>
        <Button size="sm" onPress={() => view.set("hostOverview")}>view hostOverview</Button>
        <Button size="sm" onPress={() => view.set("hostConnections")}>view hostConnections</Button>
        <Button size="sm" onPress={() => view.set("hostAccessRules")}>view hostAccessRules</Button>
      </View>
      <Text accessibilityLabel="visible-hosts">{visibleHostNames()}</Text>
      <Text accessibilityLabel="log">{logSig().join("\n")}</Text>
      <ShareResourceSheet
        open={view() === "sheet"}
        target={WORKSPACE_TARGET}
        onClose={() => view.set(null)}
      />
      <HostSharingSheet
        open={view() === "hostSheet"}
        serverId="s1"
        hostName="Owner Mac"
        onClose={() => view.set(null)}
      />
      <If when={view() === "page"}>
        <SharedWithMePage />
      </If>
      <If when={view() === "appearance"}>
        <View class="gap-2">
          <AppearanceCard serverId="s1" />
          <View class="flex-row items-center gap-2" accessibilityLabel="external-badge">
            <HostColorDot serverId="s1" />
            <HostBadgeChip serverId="s1" label="Owner Mac" isLocal={false} />
          </View>
        </View>
      </If>
      <If when={view() === "hostOverview"}>
        <HostOverviewSettingsPage serverId="s1" />
      </If>
      <If when={view() === "hostConnections"}>
        <HostConnectionsSettingsPage serverId="s1" />
      </If>
      <If when={view() === "hostAccessRules"}>
        <HostAccessRulesSettingsPage serverId="s1" />
      </If>
    </View>
  );
}

mount(() => (
  <AitStoreContext.Provider value={store}>
    <HostSettingsPortContext.Provider value={hostSettingsPort}>
      <SharingPortContext.Provider value={port}>
        <Fixture />
      </SharingPortContext.Provider>
    </HostSettingsPortContext.Provider>
  </AitStoreContext.Provider>
));

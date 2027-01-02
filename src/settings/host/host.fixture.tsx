// Test harness: the host settings pages over an in-memory `HostSettingsPort`. Buttons on top choose
// the scenario and the page; every write is recorded in the log line.

import type { AccountView } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import {
  type AccessRule,
  type DaemonConfig,
  type HostSettingsPort,
  HostSettingsPortContext,
  type StorageWorkspace,
  type WorkspaceStorage,
} from "@/contracts/host-settings";
import { type SharingPort, SharingPortContext } from "@/sharing";
import { type DaemonPort, setDaemonPort } from "@/hosts";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";
import { Button } from "@/ui";

import { AccountContext, type AccountPort } from "../account";
import { HostRequestContext } from "../host-sync";
import { HostSettingsPageRouter, type HostSettingsSectionId } from "../HostSettingsPages";
import { HostConnectionsSettingsPage } from "./ConnectionsPage";

initThemeBus(BUILTIN_THEME_PRESETS);

const logSig = signal<readonly string[]>([]);
const record = (name: string, ...parts: unknown[]) =>
  logSig.update((lines) => [...lines, [name, ...parts.map((part) => JSON.stringify(part))].join(" ")]);

const SHARE = "00000000-0000-4000-8000-000000000001";

/** Moves as the host list does, without the Host going away. */
const sample = signal(0);

const world = {
  online: true,
  failRead: false,
  /** The code a write fails with. */
  failWrite: null as string | null,
  config: {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    gitWorktreeSubcommand: "worktree",
    backgroundAgentNotifications: true,
    appendSystemPrompt: "old prompt",
    terminalProfiles: [
      { id: "one", name: "One", command: "sh", args: ["-l"], icon: "claude" },
      { id: "two", name: "Two", command: "bash" },
    ],
  } as DaemonConfig,
  rules: [] as readonly AccessRule[],
  shares: [
    {
      settingId: SHARE,
      shareId: SHARE,
      resourceKind: "project" as const,
      permission: "viewer" as const,
      displayName: "Demo project",
      state: "accepted" as const,
    },
  ] as readonly import("@/contracts/host-settings").ShareSetting[],
  doctorFailed: false,
  storage: { state: "idle", entries: [] } as WorkspaceStorage,
  workspaces: [] as readonly StorageWorkspace[],
};

async function read<T>(value: () => T): Promise<T> {
  if (world.failRead) throw new Error("the Host refused the read");
  return value();
}

async function write<T>(name: string, parts: unknown[], apply: () => T): Promise<T> {
  record(name, ...parts);
  if (world.failWrite) {
    throw Object.assign(new Error("disk is full"), { code: world.failWrite });
  }
  return apply();
}

const port: HostSettingsPort = {
  host: () => {
    sample();
    return { online: world.online, wholeHost: true };
  },
  supports: () => world.online,
  config: () => {
    record("read config");
    return read(() => world.config);
  },
  patchConfig: (_serverId, patch) =>
    write("patch", [patch], () => {
      world.config = {
        ...world.config,
        ...patch,
        mcp: { ...world.config.mcp, ...patch.mcp },
      };
      return world.config;
    }),
  onConfigChanged: () => () => {},
  accessRules: () => read(() => ({ rules: world.rules, recentDenials: [] })),
  setAccessRules: (_serverId, rules) =>
    write("rules", [rules], () => {
      world.rules = rules;
      return { rules, recentDenials: [] };
    }),
  shares: () =>
    read(() => ({
      shares: world.shares,
      groups: [],
      recentDevices: [],
    })),
  storage: () => read(() => world.storage),
  scanStorage: () => write("scan", [], () => world.storage),
  compactStorage: () =>
    write("compact", [], () => ({
      outcomes: [{ pool: "p", freedBytes: 1048576, physicalBytesBefore: 3145728, physicalBytesAfter: 2097152, busyWorkspaces: 0 }],
    })),
  doctorStorage: () =>
    write("doctor", [], () => ({
      outcomes: [
        world.doctorFailed
          ? {
              pool: "p",
              ok: false,
              message: "corrupted blob 0123456789abcdef in pool-p; run manual recovery before compacting",
            }
          : { pool: "p", ok: true },
      ],
    })),
  workspaces: () => world.workspaces,
  archiveWorkspace: (_serverId, workspaceId) => write("archive", [workspaceId], () => {}),
  restartDaemon: () => write("restart", [], () => {}),
};

const measured: WorkspaceStorage = {
  state: "complete",
  entries: [
    { workspaceId: "w1", path: "/wt/big", reclaimPath: "/wt/big", status: "measured", bytes: 3 * 1048576, sharedPool: "p" },
    { workspaceId: "w2", path: "/repo", reclaimPath: null, status: "measured", bytes: 1048576 },
  ],
  sharedPools: [
    { pool: "p", physicalBytes: 1048576, logicalBytes: 3 * 1048576, storedBytes: 1048576, reusableBytes: 512, activeWorkspaces: 1, needsCompact: true },
  ],
};

const SCENARIOS: Record<string, () => void> = {
  ready: () => {},
  measured: () => {
    world.storage = measured;
    world.workspaces = [
      { id: "w1", name: "feature", directory: "/wt/big", kind: "worktree", archiving: false, dirty: true },
      { id: "w2", name: "main", directory: "/repo", kind: "local_checkout", archiving: false, dirty: false },
    ];
  },
  doctorFailed: () => {
    world.doctorFailed = true;
    world.storage = measured;
    world.workspaces = [
      { id: "w1", name: "feature", directory: "/wt/big", kind: "worktree", archiving: false, dirty: true },
      { id: "w2", name: "main", directory: "/repo", kind: "local_checkout", archiving: false, dirty: false },
    ];
  },
  legacyCustom: () => {
    world.shares = [
      {
        settingId: SHARE,
        shareId: SHARE,
        resourceKind: "node",
        permission: "operate",
        displayName: "Legacy node",
        state: "accepted",
      },
      {
        settingId: "00000000-0000-4000-8000-000000000002",
        shareId: "00000000-0000-4000-8000-000000000002",
        resourceKind: "project",
        permission: { agents: "own" },
        displayName: "Custom project",
        state: "accepted",
      },
    ];
  },
  offline: () => {
    world.online = false;
  },
  unreadable: () => {
    world.failRead = true;
  },
  refused: () => {
    world.failWrite = "host_rejected";
  },
  lost: () => {
    world.failWrite = "core_connection_lost";
  },
};

const sampleHosts = () => sample.update((n) => n + 1);

const PAGES: readonly HostSettingsSectionId[] = [
  "host",
  "connections",
  "access-rules",
  "agents",
  "metadata",
  "workspaces",
  "storage",
  "terminals",
];

// This computer's daemon, stopped and managed, with or without an `aitd` to run.
const daemonPortWith = (bundled: boolean): DaemonPort => ({
  isSupported: () => true,
  locateBinary: async () => (bundled ? { path: "/app/aitd", source: "bundled", version: null } : null),
  status: () => ({
    phase: "stopped",
    serverId: "s1",
    pid: null,
    listen: null,
    version: null,
    startedAtMs: null,
    dataDir: "/data",
    reattached: false,
    upgradeWaiting: false,
    owned: false,
    failure: null,
  }),
  onStatus: () => () => {},
  settings: () => ({ enabled: true, listen: "127.0.0.1:0", keepRunningAfterQuit: false, binaryPath: null }),
  setSettings: () => Promise.reject(new Error("not asked")),
  start: () => Promise.reject(new Error("not asked")),
  stop: () => Promise.reject(new Error("not asked")),
  restart: () => Promise.reject(new Error("not asked")),
  readLog: async () => "",
});
setDaemonPort(daemonPortWith(false));

const signedOutAccount: AccountView = {
  phase: "signedOut",
  center: { kind: "auto" },
  centerUrl: null,
  userName: null,
  deviceVerified: false,
  credentialPersistenceUnavailable: true,
  error: null,
};

const accountStub = {
  view: () => signedOutAccount,
  onChange: () => () => {},
} as unknown as AccountPort;

function Fixture() {
  const page = signal<HostSettingsSectionId | null>(null);
  const directConnections = signal(false);
  const serverId = signal("s1");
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
        <Each of={PAGES}>
          {(id) => (
            <Button
              size="sm"
              onPress={() => {
                directConnections.set(false);
                page.set(id());
              }}
            >
              {`page ${id()}`}
            </Button>
          )}
        </Each>
      </View>
      <View class="flex-row flex-wrap gap-1">
        <Button size="sm" onPress={() => setDaemonPort(daemonPortWith(true))}>
          bundle aitd
        </Button>
        <Button size="sm" onPress={sampleHosts}>
          sample hosts
        </Button>
        <Button size="sm" onPress={() => serverId.set(serverId() === "s1" ? "s2" : "s1")}>
          switch host
        </Button>
        <Button size="sm" onPress={() => (switchOnNameRead = () => serverId.set("s1"))}>
          switch on confirm
        </Button>
        <Button
          size="sm"
          onPress={() => {
            page.set(null);
            directConnections.set(true);
          }}
        >
          direct connections
        </Button>
      </View>
      <Text accessibilityLabel="log">{logSig().join("\n")}</Text>
      <If when={page()}>{(id) => <HostSettingsPageRouter serverId={serverId()} section={id()} />}</If>
      <If when={directConnections()}>
        <HostConnectionsSettingsPage serverId={serverId()} />
      </If>
    </View>
  );
}

const sharingPort: SharingPort = {
  sharedTimeline: () => Promise.reject(new Error("no shared session here")),
  sendShared: () => Promise.reject(new Error("no shared session here")),
  host: () => ({ online: world.online, isGuest: false, supportsSharing: world.online }),
  account: () => ({ signedIn: false, centerUrl: null, userName: null, accountId: null }),
  listShares: (serverId) =>
    read(() => ({
      shares:
        serverId === "s1"
          ? [
              {
                settingId: SHARE,
                shareId: SHARE,
                resourceKind: "project",
                resourceKey: "/repo",
                groupId: null,
                permission: "viewer",
                audience: "people",
                recipients: [],
                displayName: "Demo project",
                projectName: "demo",
                state: "accepted",
                missingRecipients: [],
              },
            ]
          : [],
      groups: [],
    })),
  listGroups: () => read(() => []),
  setShare: async (_serverId, input) => ({
    settingId: SHARE,
    shareId: SHARE,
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
  }),
  removeShare: async () => ({ removed: true }),
  listTasks: () => read(() => []),
  submitTask: async () => ({ id: "task-1" }),
  createInvitation: async () => {
    throw new Error("Sign in to AIT to generate an invitation link.");
  },
  soleRecipient: async () => null,
};


// A native dialog holds every press until it is answered: its host's name being read switches.
let switchOnNameRead: (() => void) | null = null;

// Two hosts under `s1` and `s2` so switching and removing can be verified.
const mock = createMockAitStore();
const baseHost = mock.hosts()[0]!;
const hostList = signal([
  { ...baseHost, id: "s1", name: "Host One", isLocal: false },
  Object.defineProperty({ ...baseHost, id: "s2", name: "Host Two", isLocal: false }, "name", {
    enumerable: true,
    get: () => {
      const move = switchOnNameRead;
      switchOnNameRead = null;
      if (move) queueMicrotask(move);
      return "Host Two";
    },
  }),
]);
const store = {
  ...mock,
  hosts: () => hostList(),
  hostSnapshot: (id: string) => ({
    serverId: id,
    status: world.online ? ("online" as const) : ("offline" as const),
    features: {} as never,
  }),
  openSettings: (section?: string, serverId?: string) => record("openSettings", section, serverId),
  removeHost: (id: string) => {
    record("removeHost", id);
    hostList.update((list) => list.filter((one) => one.id !== id));
  },
};

mount(() => (
  <AitStoreContext.Provider value={store}>
    <AccountContext.Provider value={accountStub}>
      <HostRequestContext.Provider value={async () => ({})}>
        <HostSettingsPortContext.Provider value={port}>
          <SharingPortContext.Provider value={sharingPort}>
            <Fixture />
          </SharingPortContext.Provider>
        </HostSettingsPortContext.Provider>
      </HostRequestContext.Provider>
    </AccountContext.Provider>
  </AitStoreContext.Provider>
));

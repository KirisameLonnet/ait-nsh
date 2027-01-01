// Test harness: the host settings pages over an in-memory `HostSettingsPort`. Buttons on top choose
// the scenario and the page; every write is recorded in the log line.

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
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";
import { Button } from "@/ui";

import { HostSettingsPageRouter, type HostSettingsSectionId } from "../HostSettingsPages";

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
      shares: [
        {
          settingId: SHARE,
          shareId: SHARE,
          resourceKind: "project" as const,
          permission: "viewer",
          displayName: "Demo project",
          state: "accepted" as const,
        },
      ],
      groups: [],
      recentDevices: [],
    })),
  storage: () => read(() => world.storage),
  scanStorage: () => write("scan", [], () => world.storage),
  compactStorage: () =>
    write("compact", [], () => ({
      outcomes: [{ pool: "p", freedBytes: 1048576, physicalBytesBefore: 3145728, physicalBytesAfter: 2097152, busyWorkspaces: 0 }],
    })),
  doctorStorage: () => write("doctor", [], () => ({ outcomes: [{ pool: "p", ok: true }] })),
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
  "access-rules",
  "agents",
  "metadata",
  "workspaces",
  "storage",
  "terminals",
];

function Fixture() {
  const page = signal<HostSettingsSectionId | null>(null);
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
            <Button size="sm" onPress={() => page.set(id())}>
              {`page ${id()}`}
            </Button>
          )}
        </Each>
      </View>
      <Button size="sm" onPress={sampleHosts}>
        sample hosts
      </Button>
      <Text accessibilityLabel="log">{logSig().join("\n")}</Text>
      <If when={page()}>{(id) => <HostSettingsPageRouter serverId="s1" section={id()} />}</If>
    </View>
  );
}

const sharingPort: SharingPort = {
  sharedTimeline: () => Promise.reject(new Error("no shared session here")),
  sendShared: () => Promise.reject(new Error("no shared session here")),
  host: () => ({ online: world.online, isGuest: false, supportsSharing: world.online }),
  account: () => ({ signedIn: false, centerUrl: null, userName: null, accountId: null }),
  listShares: () => read(() => ({ shares: [], groups: [] })),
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

// The mock store's first Host, under the id the port answers for.
const mock = createMockAitStore();
const store = { ...mock, hosts: () => mock.hosts().slice(0, 1).map((one) => ({ ...one, id: "s1", isLocal: false })) };

mount(() => (
  <AitStoreContext.Provider value={store}>
    <HostSettingsPortContext.Provider value={port}>
      <SharingPortContext.Provider value={sharingPort}>
        <Fixture />
      </SharingPortContext.Provider>
    </HostSettingsPortContext.Provider>
  </AitStoreContext.Provider>
));

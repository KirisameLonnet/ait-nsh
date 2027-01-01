// The desktop shell with a switchable guest Host: which menus offer `Share…`, and for what.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
} from "@/contracts";
import type { CorePort } from "@/runtime/host";
import { createSharingPort } from "@/runtime/sharing";
import type { AccountPort } from "@/settings/account";
import { AppShell } from "@/shell/AppShell";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { SharingPortContext } from "./port";

initThemeBus(BUILTIN_THEME_PRESETS);

const guest = signal(false);
const sent = signal<readonly string[]>([]);
const mock = createMockAitStore();
const HOST = mock.hosts()[0]!.id;
const PROJECT = "remote:github.com/acme/repo";
/** As the runtime names things: `serverId/id`, where a project's id has slashes of its own. */
const keyed = (id: string) => `${HOST}/${id}`;

const store: AitStorePort = {
  ...mock,
  hosts: () =>
    mock.hosts().map((host) => (guest() ? { ...host, sharePermission: "view" as const } : host)),
  projects: (serverId) => mock.projects(serverId).map((one) => ({ ...one, id: keyed(PROJECT) })),
  // A pinned workspace leaves its project, and the seed has no other one.
  workspaces: () =>
    mock
      .workspaces()
      .map((one) => ({ ...one, id: keyed(one.id), projectId: keyed(PROJECT), pinned: false })),
  agentById: (agentId, serverId) => {
    const agent = mock.agentById(agentId, serverId);
    return agent ? { ...agent, id: keyed(agent.id) } : undefined;
  },
};

const DIRECT = {
  settingId: "direct",
  resourceKind: "project",
  resourceKey: PROJECT,
  permission: "viewer",
  audience: "people",
  recipients: [],
  state: "accepted",
  missingRecipients: [],
};

// The real port, so what leaves it is what a Host would get.
const core = {
  hosts: () => [{ serverId: HOST, status: "online", sharePermission: guest() ? "view" : null }],
  onHosts: () => () => {},
  host: () => ({
    implements: () => true,
    request: async (method: string, params: Record<string, unknown>) => {
      sent.update((lines) => [...lines, JSON.stringify({ method, ...params })]);
      if (method !== "share.list.request") {
        return { share: { ...DIRECT, ...params, settingId: "made" } };
      }
      return {
        shares: [DIRECT],
        groups: [{ groupId: "g1", name: "Core Team", status: "active", myRole: "admin" }],
      };
    },
  }),
} as unknown as CorePort;

const account = {
  view: () => ({ phase: "signedOut", userName: null, centerUrl: null }),
  onChange: () => () => {},
} as unknown as AccountPort;

const port = createSharingPort(core, account);

const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <CommandRegistryContext.Provider value={commands}>
            <PanelRegistryContext.Provider value={panels}>
              <SharingPortContext.Provider value={port}>
                <View class="flex-1 bg-background">
                  <Button size="sm" onPress={() => guest.set(true)}>
                    become guest
                  </Button>
                  <Text accessibilityLabel="sent">{sent().join("\n")}</Text>
                  <AppShell />
                </View>
              </SharingPortContext.Provider>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));

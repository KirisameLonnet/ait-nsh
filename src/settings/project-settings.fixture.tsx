import { mount, Scroll, signal, Text, View } from "nsh";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import {
  type ProjectConfigReadResult,
  type ProjectConfigWriteResult,
  type ProjectSettingsPort,
  ProjectSettingsPortContext,
  setSelectedProjectSettingsTarget,
} from "./project-port";
import { ProjectSettingsSection } from "./ProjectSettingsPage";

initThemeBus(BUILTIN_THEME_PRESETS);

const modeSig = signal<"ok" | "invalid" | "stale">("ok");
const callsSig = signal<string[]>([]);
const record = (entry: string) => callsSig.update((list) => [...list, entry]);

const fixturePort: ProjectSettingsPort = {
  host: () => ({
    online: true,
    canManage: true,
    supportsCustomIcon: true,
  }),
  meta: () => ({ customName: null, customIconRevision: null }),
  rename: async (_serverId, projectId, customName) => {
    record(`rename:${projectId}:${String(customName)}`);
    return { customName };
  },
  getIcon: async () => null,
  setIcon: async (_serverId, projectId, source) => {
    record(`icon:${projectId}:${source.type}`);
  },
  readConfig: async (_serverId, repoRoot): Promise<ProjectConfigReadResult> => {
    record(`read:${repoRoot}`);
    if (modeSig() === "invalid") {
      return { ok: false, repoRoot, error: { code: "invalid_project_config" } };
    }
    return {
      ok: true,
      repoRoot,
      config: {
        worktree: { setup: "npm install", teardown: "echo done" },
        scripts: { dev: { command: "npm run dev", type: "service", port: 3000 } },
        metadataGeneration: { branchName: { instructions: "Use feat/" } },
      },
      revision: { mtimeMs: 100, size: 42 },
      hasUncommittedWorktreeSetupChanges: true,
    };
  },
  writeConfig: async (_serverId, repoRoot, config, expectedRevision): Promise<ProjectConfigWriteResult> => {
    record(`write:${repoRoot}:${String(expectedRevision?.mtimeMs)}`);
    if (modeSig() === "stale") {
      return {
        ok: false,
        repoRoot,
        error: { code: "stale_project_config", currentRevision: { mtimeMs: 200, size: 50 } },
      };
    }
    return {
      ok: true,
      repoRoot,
      config,
      revision: { mtimeMs: 101, size: 44 },
      hasUncommittedWorktreeSetupChanges: false,
    };
  },
};

function ProjectSettingsFixture() {
  const baseStore = createMockAitStore();
  const host = baseStore.hosts()[0]!;
  const project = { id: `${host.id}/p1`, serverId: host.id, name: "demo", rootPath: "/tmp/demo", git: true };
  const store = {
    ...baseStore,
    projects: (serverId?: string) => (!serverId || serverId === host.id ? [project] : []),
  };
  setSelectedProjectSettingsTarget({ serverId: host.id, projectId: project.id });

  return (
    <AitStoreContext.Provider value={store}>
      <ProjectSettingsPortContext.Provider value={fixturePort}>
        <Scroll class="flex-1 bg-background">
          <View class="p-4">
            <ProjectSettingsSection serverId={host.id} />
          </View>
        </Scroll>
        <Text accessibilityLabel="calls">{callsSig().join("|")}</Text>
      </ProjectSettingsPortContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <ProjectSettingsFixture />);

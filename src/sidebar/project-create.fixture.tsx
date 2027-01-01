import { mount, signal, Text, View } from "nsh";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { CreateDirectoryForm, GithubCloneForm } from "./NewProjectModes";
import { type ProjectCreatePort, ProjectCreatePortContext } from "./project-create-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const resultSig = signal("");

const fixturePort: ProjectCreatePort = {
  host: () => ({
    online: true,
    supportsCreateDirectory: true,
    supportsGithubClone: true,
    supportsGithubSearch: true,
  }),
  searchGithubRepos: async () => ({
    status: "success",
    repositories: [
      {
        id: "r1",
        name: "ait-demo",
        nameWithOwner: "example/ait-demo",
        description: "Mock demo repo",
        visibility: "private",
        updatedAt: "2026-12-30T00:00:00.000Z",
        cloneUrl: "https://github.com/example/ait-demo.git",
      },
    ],
  }),
  cloneGithubRepo: async (_sid, input) => {
    input.onProgress?.({ repo: input.repo, phase: "receiving", percent: 50 });
    return {
      checkoutPath: `${input.targetDirectory}/ait-demo`,
      project: {
        id: "s1/p-cloned",
        serverId: "s1",
        name: "ait-demo",
        rootPath: `${input.targetDirectory}/ait-demo`,
        git: true,
      },
    };
  },
  createDirectory: async (_sid, parentPath, name) => ({
    directoryPath: `${parentPath}/${name}`,
    project: {
      id: "s1/p-dir",
      serverId: "s1",
      name,
      rootPath: `${parentPath}/${name}`,
    },
  }),
};

function ProjectCreateFixture() {
  const store = createMockAitStore();
  return (
    <AitStoreContext.Provider value={store}>
      <ProjectCreatePortContext.Provider value={fixturePort}>
        <View class="flex-1 bg-background p-4 gap-6">
          <GithubCloneForm
            serverId="s1"
            isLocal={false}
            port={fixturePort}
            onCancel={() => {}}
            onCreated={(_p, path) => resultSig.set(`cloned:${path}`)}
          />
          <CreateDirectoryForm
            serverId="s1"
            isLocal={false}
            port={fixturePort}
            onCancel={() => {}}
            onCreated={(_p, path) => resultSig.set(`dir:${path}`)}
          />
          <Text accessibilityLabel="result">{resultSig()}</Text>
        </View>
      </ProjectCreatePortContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <ProjectCreateFixture />);

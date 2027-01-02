// Fixture for sidebar ProjectHeader repository logo, fallback monogram, hover-swap chevron,
// and Super Workspaces grouping tests.

import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  type ProjectDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { ProjectIconLoaderContext, type ProjectIconLoader } from "@/ui";

import { ProjectHeader } from "./ProjectHeader";

initThemeBus(BUILTIN_THEME_PRESETS);

const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

const store = createMockAitStore();

const projectWithLogo: ProjectDescriptor = {
  id: "proj-logo",
  serverId: "host-local",
  name: "atlas-core",
  rootPath: "/workspace/atlas-core",
  git: true,
  iconRevision: "rev-logo",
};

const projectFallback: ProjectDescriptor = {
  id: "proj-fallback",
  serverId: "host-local",
  name: "billing-api",
  rootPath: "/workspace/billing-api",
  git: true,
  iconRevision: "rev-none",
};

const superGroup: ProjectDescriptor = {
  id: "ait-super-workspace",
  serverId: "host-local",
  name: "Super Workspaces",
  rootPath: "",
  superGroup: true,
};

const loaderSig = signal<Record<string, string | null>>({
  "host-local:proj-logo": PNG_DATA_URI,
  "host-local:proj-fallback": null,
});

const loader: ProjectIconLoader = {
  uriFor: (target) => loaderSig()[`${target.serverId}:${target.projectId}`] ?? null,
  invalidate: () => {},
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <ProjectIconLoaderContext.Provider value={loader}>
          <View class="w-[260px] flex-1 gap-2 bg-ait-sidebar p-2">
            <View testID="header-with-logo">
              <ProjectHeader
                sectionKey="project:host-local:proj-logo"
                title={projectWithLogo.name}
                project={projectWithLogo}
                grouping={false}
                collapsed={false}
                count={2}
              />
            </View>
            <View testID="header-fallback">
              <ProjectHeader
                sectionKey="project:host-local:proj-fallback"
                title={projectFallback.name}
                project={projectFallback}
                grouping={false}
                collapsed={true}
                count={3}
              />
            </View>
            <View testID="header-super">
              <ProjectHeader
                sectionKey="project:host-local:ait-super-workspace"
                title="Super Workspaces"
                project={superGroup}
                grouping={true}
                collapsed={false}
                count={1}
              />
            </View>
          </View>
        </ProjectIconLoaderContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));

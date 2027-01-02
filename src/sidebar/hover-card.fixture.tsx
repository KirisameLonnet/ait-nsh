import { mount, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type WorkspaceDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/ui";

import { WorkspaceRow } from "./WorkspaceRow";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();

const ws: WorkspaceDescriptor = {
  id: "wks-hover-test",
  serverId: "host-local",
  projectId: "proj-1",
  projectName: "ait-nsh",
  title: "Hover Target Workspace",
  branch: "feat/hover-card",
  baseBranch: "main",
  path: "/tmp/ait-nsh",
  isolation: "worktree",
  status: "done",
  unread: false,
  pinned: true,
  updatedAt: 1_767_200_000_000,
  diffStats: {
    additions: 12,
    deletions: 3,
    filesChanged: 2,
    isDirty: true,
    aheadOfOrigin: 0,
    behindOrigin: 0,
  },
  labelIds: [],
};

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <View class="flex-1 gap-4 bg-background p-6">
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Other Menu
          </MenuTrigger>
          <MenuContent>
            <MenuItem>Other Action</MenuItem>
          </MenuContent>
        </Menu>
        <View testID="hover-row" class="w-64">
          <WorkspaceRow workspace={ws} now={1_767_200_060_000} />
        </View>
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));

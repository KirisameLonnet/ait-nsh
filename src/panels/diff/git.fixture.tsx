import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { CommitsSection } from "./CommitsSection";
import { type GitPort, GitPortContext } from "./git-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const openedSig = signal("");

const fixtureGit: GitPort = {
  host: () => ({
    online: true,
    supportsCommitsList: true,
    supportsRefresh: true,
    supportsSetBase: true,
    supportsRenameBranch: true,
    supportsMergeFromBase: true,
  }),
  listCommits: async () => ({
    baseRef: "main",
    commits: [
      {
        sha: "abcdef1234567890",
        shortSha: "abcdef1",
        subject: "feat: wire commits section",
        authorName: "Dev",
        authorDate: "2026-12-31T12:00:00.000Z",
        isOnRemote: false,
        isOnBase: false,
      },
      {
        sha: "1111111222222222",
        shortSha: "1111111",
        subject: "chore: on base",
        authorName: "Dev",
        authorDate: "2026-12-30T12:00:00.000Z",
        isOnRemote: true,
        isOnBase: true,
      },
    ],
  }),
  branchSuggestions: async () => ({ branches: ["main", "feat/demo"], branchDetails: [] }),
  validateBranch: async () => ({ exists: true, resolvedRef: "refs/heads/main", isRemote: false, error: null }),
  switchBranch: async (_ws, branch) => ({ branch, source: "local" }),
  setBase: async () => {},
  renameBranch: async (_ws, branch) => ({ currentBranch: branch }),
  stashList: async () => [],
  stashSave: async () => {},
  stashPop: async () => {},
  mergeFromBase: async () => {},
  refresh: async () => {},
};

function GitFixture() {
  return (
    <GitPortContext.Provider value={fixtureGit}>
      <View class="flex-1 bg-background p-4 gap-3">
        <CommitsSection workspaceId="s1/w1" onCommitPress={(sha) => openedSig.set(sha)} />
        <Text accessibilityLabel="opened">{openedSig()}</Text>
      </View>
    </GitPortContext.Provider>
  );
}

mount(() => <GitFixture />);

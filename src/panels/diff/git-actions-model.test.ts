import { describe, expect, test } from "nsh/test";

import {
  createMockDaemonClient,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/contracts";

import {
  clearNotificationsForHost,
  notifications,
  resetNotificationStore,
} from "@/notifications";

import {
  checkGitWorkspaceStatus,
  clearGitWorkspaceState,
  computeGitActionsModel,
  executeGitActionOnce,
  gitWorkspaceUnknownOutcome,
  isGitWorkspace,
  isGitWorkspaceLocked,
  runGitWorkspaceWriteOnce,
} from "./git-actions-model";
import type { GitPort } from "./git-port";

function makeWorkspace(patch: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id: "ws-1",
    serverId: "host-1",
    projectId: "proj-1",
    projectName: "demo",
    title: "Feature work",
    branch: "feat/demo",
    baseBranch: "main",
    path: "/repo/demo",
    isolation: "worktree",
    status: "done",
    unread: false,
    pinned: false,
    updatedAt: 1,
    labelIds: [],
    diffStats: {
      additions: 0,
      deletions: 0,
      filesChanged: 0,
      isDirty: false,
      aheadOfOrigin: 0,
      behindOrigin: 0,
    },
    ...patch,
  };
}

const gitProject: ProjectDescriptor = {
  id: "proj-1",
  serverId: "host-1",
  name: "demo",
  rootPath: "/repo/demo",
  git: true,
};

const plainDirProject: ProjectDescriptor = {
  id: "proj-2",
  serverId: "host-1",
  name: "notes",
  rootPath: "/tmp/notes",
  git: false,
};

describe("shared Git actions model", () => {
  test("detects non-git directories and isolated copies", () => {
    expect(isGitWorkspace(undefined)).toBe(false);
    expect(isGitWorkspace(makeWorkspace({ branch: undefined }), plainDirProject)).toBe(false);
    expect(isGitWorkspace(makeWorkspace({ branch: "main" }), plainDirProject)).toBe(false);
    expect(
      isGitWorkspace(makeWorkspace({ isolatedSourceDirectory: "/tmp/plain" }), gitProject),
    ).toBe(false);
    expect(isGitWorkspace(makeWorkspace(), gitProject)).toBe(true);
  });

  test("computes primary step across clean, dirty, unpushed, open PR, and mergeable states", () => {
    const allowAll = () => true;

    // 1. Clean on base branch -> Up to date
    const cleanBase = computeGitActionsModel({
      workspace: makeWorkspace({ branch: "main", baseBranch: "main" }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(cleanBase.primary).toEqual({
      kind: "state",
      state: "up-to-date",
      label: "Up to date",
      tone: "neutral",
    });

    // 2. Clean feature branch (pushed, no PR) -> Create PR
    const cleanFeature = computeGitActionsModel({
      workspace: makeWorkspace({ branch: "feat/demo", baseBranch: "main" }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(cleanFeature.primary).toMatchObject({
      kind: "action",
      action: "create_pr",
      label: "Create PR",
    });

    // 3. Dirty working tree -> Commit
    const dirty = computeGitActionsModel({
      workspace: makeWorkspace({
        diffStats: {
          additions: 42,
          deletions: 7,
          filesChanged: 3,
          isDirty: true,
          aheadOfOrigin: 2,
          behindOrigin: 0,
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(dirty.primary).toMatchObject({ kind: "action", action: "commit", label: "Commit" });
    expect(dirty.secondary).not.toContain("commit");
    expect(dirty.secondary).toContain("push");

    // 4. Clean with unpushed commits -> Push
    const unpushed = computeGitActionsModel({
      workspace: makeWorkspace({
        diffStats: {
          additions: 0,
          deletions: 0,
          filesChanged: 0,
          isDirty: false,
          aheadOfOrigin: 2,
          behindOrigin: 0,
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(unpushed.primary).toMatchObject({ kind: "action", action: "push", label: "Push (2)" });

    // 5. Behind remote -> Pull; diverged -> Rebase
    const behind = computeGitActionsModel({
      workspace: makeWorkspace({
        diffStats: {
          additions: 0,
          deletions: 0,
          filesChanged: 0,
          isDirty: false,
          aheadOfOrigin: 0,
          behindOrigin: 3,
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(behind.primary).toMatchObject({ kind: "action", action: "pull", label: "Pull (3)" });

    const diverged = computeGitActionsModel({
      workspace: makeWorkspace({
        diffStats: {
          additions: 0,
          deletions: 0,
          filesChanged: 0,
          isDirty: false,
          aheadOfOrigin: 1,
          behindOrigin: 2,
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(diverged.primary).toMatchObject({ kind: "action", action: "rebase", label: "Rebase" });

    // 6. Open PR (draft or failing checks) -> View PR (not mergeable yet)
    const draftPr = computeGitActionsModel({
      workspace: makeWorkspace({
        pr: {
          number: 164,
          title: "Status bar actions",
          state: "draft",
          url: "https://example.invalid/pr/164",
          checksStatus: "passing",
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(draftPr.prMergeReady).toBe(false);
    expect(draftPr.primary).toMatchObject({ kind: "action", action: "open_pr", label: "View PR" });

    const failingPr = computeGitActionsModel({
      workspace: makeWorkspace({
        pr: {
          number: 164,
          title: "Status bar actions",
          state: "open",
          url: "https://example.invalid/pr/164",
          checksStatus: "failing",
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
    });
    expect(failingPr.prMergeReady).toBe(false);
    expect(failingPr.primary).toMatchObject({
      kind: "action",
      action: "open_pr",
      label: "View PR",
    });

    // 7. Open PR ready to merge -> Merge PR (selected method)
    const mergeablePr = computeGitActionsModel({
      workspace: makeWorkspace({
        pr: {
          number: 164,
          title: "Status bar actions",
          state: "open",
          url: "https://example.invalid/pr/164",
          checksStatus: "passing",
        },
      }),
      project: gitProject,
      hostOnline: true,
      canRun: allowAll,
      mergeMethod: "rebase",
    });
    expect(mergeablePr.prMergeReady).toBe(true);
    expect(mergeablePr.primary).toMatchObject({
      kind: "action",
      action: "merge_pr",
      label: "Merge PR (rebase)",
      mergeMethod: "rebase",
    });
  });

  test("omits all write actions for read-only guests and offline hosts", () => {
    const dirtyWs = makeWorkspace({
      diffStats: {
        additions: 10,
        deletions: 2,
        filesChanged: 1,
        isDirty: true,
        aheadOfOrigin: 1,
        behindOrigin: 0,
      },
      pr: {
        number: 12,
        title: "Demo PR",
        state: "open",
        url: "https://example.invalid/pr/12",
      },
    });

    const readOnly = computeGitActionsModel({
      workspace: dirtyWs,
      project: gitProject,
      hostOnline: true,
      canRun: () => false,
    });
    expect(readOnly.readOnly).toBe(true);
    expect(readOnly.canWriteAny).toBe(false);
    expect(readOnly.secondary).toEqual([]);
    expect(readOnly.canMergePr).toBe(false);
    expect(readOnly.canReset).toBe(false);
    expect(readOnly.primary).toEqual({
      kind: "state",
      state: "read-only",
      label: "Read-only",
      tone: "neutral",
    });

    const offline = computeGitActionsModel({
      workspace: dirtyWs,
      project: gitProject,
      hostOnline: false,
      canRun: () => true,
    });
    expect(offline.canWriteAny).toBe(false);
    expect(offline.secondary).toEqual([]);
    expect(offline.primary).toEqual({
      kind: "state",
      state: "offline",
      label: "Host offline",
      tone: "warning",
    });
  });

  test("write-once locks on unknown outcome without retrying until Check status succeeds", async () => {
    clearGitWorkspaceState("ws-lost");
    let calls = 0;
    const base = createMockDaemonClient();
    const daemon = {
      ...base,
      forServer: () => daemon,
      async runGitAction() {
        calls += 1;
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      },
    };

    const ok = await executeGitActionOnce({
      daemon,
      serverId: "host-1",
      workspaceId: "ws-lost",
      action: "push",
    });
    expect(ok).toBe(false);
    expect(calls).toBe(1);
    expect(isGitWorkspaceLocked("ws-lost")).toBe(true);
    expect(gitWorkspaceUnknownOutcome("ws-lost")?.actionLabel).toBe("Push");

    // Second write attempt while locked must not fire.
    const second = await executeGitActionOnce({
      daemon,
      serverId: "host-1",
      workspaceId: "ws-lost",
      action: "push",
    });
    expect(second).toBe(false);
    expect(calls).toBe(1);

    // Check status when git is unavailable or host is offline or refresh fails must stay locked.
    const errors: string[] = [];
    const onError = (title: string, description: string) => {
      errors.push(`${title}: ${description}`);
    };
    const noGit = await checkGitWorkspaceStatus({
      workspaceId: "ws-lost",
      serverId: "host-1",
      git: undefined,
      onError,
    });
    expect(noGit).toBe(false);
    expect(isGitWorkspaceLocked("ws-lost")).toBe(true);

    let refreshed = 0;
    const offlinePort = {
      host: () => ({ online: false }),
      async refresh() {
        refreshed += 1;
      },
    } as unknown as GitPort;
    const offlineCheck = await checkGitWorkspaceStatus({
      workspaceId: "ws-lost",
      serverId: "host-1",
      git: offlinePort,
      onError,
    });
    expect(offlineCheck).toBe(false);
    expect(refreshed).toBe(0);
    expect(isGitWorkspaceLocked("ws-lost")).toBe(true);

    const failingPort = {
      host: () => ({ online: true }),
      async refresh() {
        refreshed += 1;
        throw new Error("refresh failed");
      },
    } as unknown as GitPort;
    const failCheck = await checkGitWorkspaceStatus({
      workspaceId: "ws-lost",
      serverId: "host-1",
      git: failingPort,
      onError,
    });
    expect(failCheck).toBe(false);
    expect(refreshed).toBe(1);
    expect(isGitWorkspaceLocked("ws-lost")).toBe(true);
    expect(errors).toHaveLength(3);

    // Check status calls git.refresh and clears the lock only on success.
    const gitPort = {
      async refresh() {
        refreshed += 1;
      },
    } as unknown as GitPort;
    const checked = await checkGitWorkspaceStatus({ workspaceId: "ws-lost", git: gitPort, onError });
    expect(checked).toBe(true);
    expect(refreshed).toBe(2);
    expect(isGitWorkspaceLocked("ws-lost")).toBe(false);
    clearGitWorkspaceState("ws-lost");
  });

  test("attaches serverId to Git failure notifications so removing a host clears them", async () => {
    resetNotificationStore();
    try {
      const outcome1 = await runGitWorkspaceWriteOnce({
        serverId: "host-git-a",
        workspaceId: "ws-git-1",
        label: "Push",
        write: async () => {
          throw new Error("rejected");
        },
      });
      expect(outcome1.status).toBe("error");

      const outcome2 = await runGitWorkspaceWriteOnce({
        workspaceId: "host-git-b/ws-git-2",
        label: "Pull",
        write: async () => {
          throw Object.assign(new Error("timed out"), { code: "core_timeout" });
        },
      });
      expect(outcome2.status).toBe("unknown");

      const items = notifications();
      expect(items.find((n) => n.scope?.workspaceId === "ws-git-1")?.scope?.serverId).toBe("host-git-a");
      expect(items.find((n) => n.scope?.workspaceId === "host-git-b/ws-git-2")?.scope?.serverId).toBe(
        "host-git-b",
      );

      clearNotificationsForHost("host-git-a");
      expect(notifications().some((n) => n.scope?.serverId === "host-git-a")).toBe(false);
      expect(notifications().some((n) => n.scope?.serverId === "host-git-b")).toBe(true);

      clearNotificationsForHost("host-git-b");
      expect(notifications().length).toBe(0);
    } finally {
      clearGitWorkspaceState("ws-git-1");
      clearGitWorkspaceState("host-git-b/ws-git-2");
      resetNotificationStore();
    }
  });
});

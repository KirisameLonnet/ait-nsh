import { describe, expect, open, test } from "nsh/test";

import { createMockAitStore, type OpenWorkspacePanel } from "@/contracts";

import { resolveWorkspaceRouteState } from "./PanelHost";

describe("resolveWorkspaceRouteState", () => {
  const panel: OpenWorkspacePanel = {
    panelId: "p1",
    serverId: "host-local",
    workspaceId: "wks-missing",
    zone: "center",
    target: { kind: "agent", agentId: "a1" },
  };

  test("distinguishes ready, loading, unreachable, archived, and missing states", () => {
    const store = createMockAitStore();
    expect(
      resolveWorkspaceRouteState({ ...panel, workspaceId: "wks-foundation" }, store).kind,
    ).toBe("ready");

    // Online host + unknown workspace => missing.
    expect(resolveWorkspaceRouteState(panel, store)).toEqual({
      kind: "missing",
      hostName: "Local Workstation",
    });

    // Offline host => unreachable.
    store.upsertHost(store.hosts()[0]!, {
      ...store.hostSnapshot("host-local")!,
      status: "offline",
      errorMessage: "Timed out",
    });
    expect(resolveWorkspaceRouteState(panel, store)).toEqual({
      kind: "unreachable",
      hostName: "Local Workstation",
      status: "offline",
      error: "Timed out",
    });

    // Connecting host => loading.
    store.upsertHost(store.hosts()[0]!, {
      ...store.hostSnapshot("host-local")!,
      status: "connecting",
    });
    expect(resolveWorkspaceRouteState(panel, store)).toEqual({
      kind: "loading",
      hostName: "Local Workstation",
    });

    // Archived workspace => archived.
    store.archiveWorkspace("wks-foundation", "host-local");
    expect(
      resolveWorkspaceRouteState({ ...panel, workspaceId: "wks-foundation" }, store).kind,
    ).toBe("archived");
  });
});

describe("HomeScreen and PanelHost route gates", () => {
  test("HomeScreen shows four entry tiles, host errors, and opens provider/account settings", async () => {
    const app = await open("./start-shell.fixture.tsx", { width: 1000, height: 800, platform: "linux" });
    await app.waitFor("Add a project");
    await app.waitFor("Import session");
    await app.waitFor("Setup providers");
    await app.waitFor("Sign in");

    await app.press("scene-home-error");
    await app.waitFor("Local Workstation: Connection refused");

    await app.press("Setup providers");
    await app.waitUntil(() => app.texts().join("\n").includes("openSettings:providers:host-local"));

    await app.press("Sign in");
    await app.waitUntil(() => app.texts().join("\n").includes("openSettings:online-service:"));
    app.dispose();
  });

  test("PanelHost renders offline Retry/Manage host and missing Workspace unavailable states", async () => {
    const app = await open("./start-shell.fixture.tsx", { width: 1000, height: 800, platform: "linux" });
    await app.waitFor("Add a project");

    await app.press("scene-offline-panel");
    await app.waitFor("Local Workstation is offline");
    await app.waitFor("Socket closed");
    await app.press("Retry");
    await app.waitUntil(() => app.texts().join("\n").includes("retryHostConnection:host-local"));
    await app.press("Manage host");
    await app.waitUntil(() => app.texts().join("\n").includes("openSettings:overview:host-local"));

    await app.press("scene-missing-panel");
    await app.waitFor("Workspace unavailable");
    await app.press("Back");
    await app.waitUntil(() => app.texts().join("\n").includes("dismiss"));
    app.dispose();
  });
});

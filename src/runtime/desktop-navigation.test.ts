import { describe, expect, test } from "nsh/test";

import { createMockAitStore } from "@/contracts";

import { navigate } from "./desktop-navigation";

describe("deep link navigation", () => {
  test("opens a known agent and workspace", () => {
    const store = createMockAitStore();
    const agent = store.agentById("agent-foundation", "host-local")!;
    expect(navigate(store, { kind: "agent", serverId: agent.serverId, id: agent.id })).toBe("done");
    expect(store.activeWorkspaceId()).toBe(agent.workspaceId);
    expect(
      navigate(store, { kind: "workspace", serverId: agent.serverId, id: agent.workspaceId }),
    ).toBe("done");
  });

  test("an unknown Host or entity changes nothing", () => {
    const store = createMockAitStore();
    const before = store.activeWorkspaceId();
    expect(navigate(store, { kind: "agent", serverId: "nope", id: "agent-foundation" })).toBe(
      "unknown_host",
    );
    expect(navigate(store, { kind: "agent", serverId: "host-local", id: "nope" })).toBe("loading");
    expect(navigate(store, { kind: "workspace", serverId: "host-local", id: "nope" })).toBe(
      "loading",
    );
    expect(store.activeWorkspaceId()).toBe(before);
  });
});

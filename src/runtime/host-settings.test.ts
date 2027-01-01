import { describe, expect, test } from "nsh/test";

import { createHostSettingsPort } from "./host-settings";
import { exerciseHostSettings, recordingCore } from "./testing";

describe("host settings port", () => {
  test("every member sends the protocol's method and fields", async () => {
    const { core, sent } = recordingCore();
    const changed: string[] = [];
    const port = createHostSettingsPort(core, (serverId) => changed.push(serverId));
    const used = await exerciseHostSettings(port);
    expect([...used].sort()).toEqual(Object.keys(port).sort());
    const of = (method: string) => sent.filter((one) => one.method === method).map((one) => one.params);
    expect(of("daemon.config.set.request")[0]).toMatchObject({
      config: { mcp: { injectIntoAgents: false, acceptPeers: true }, gitWorktreeSubcommand: "layerfs" },
    });
    expect(changed).toEqual(["s1"]);
    expect(of("rules.set.request")[0]).toMatchObject({
      rules: [
        { operation: "write", when: "night", allow: false },
        { subject: "everyone", shareId: null },
      ],
    });
    expect(of("workspace.archive.request")).toEqual([{ workspaceId: "w1" }]);
    expect(of("workspace.storage.scan.request")).toEqual([{}]);
    expect(of("server.restart.request")).toEqual([{ reason: "settings_daemon_restart_s1" }]);
  });
});

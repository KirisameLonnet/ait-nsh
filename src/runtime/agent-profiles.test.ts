import { describe, expect, test } from "nsh/test";

import { createAgentProfilesPort } from "./agent-profiles";
import { recordingCore } from "./testing";

describe("agent profiles port", () => {
  test("reads and writes config.agentProfiles while preserving passthrough fields", async () => {
    const { core, sent } = recordingCore();
    const reloaded: string[] = [];
    const port = createAgentProfilesPort(core, (serverId, name) => reloaded.push(`${serverId}:${name}`));
    const initial = await port.list("s1");
    expect(initial).toEqual([{ id: "one", name: "One", provider: "codex" }]);

    await port.saveAll("s1", [
      { id: "one", name: "One edited", provider: "codex", futureField: { keep: true } },
    ]);
    expect(sent.filter((one) => one.method === "daemon.config.set.request")).toEqual([
      {
        method: "daemon.config.set.request",
        params: {
          config: {
            agentProfiles: [
              { id: "one", name: "One edited", provider: "codex", futureField: { keep: true } },
            ],
          },
        },
      },
    ]);
    expect(reloaded).toEqual(["s1:config"]);
  });
});

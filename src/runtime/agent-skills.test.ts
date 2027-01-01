import { describe, expect, test } from "nsh/test";

import { createAgentSkillsPort } from "./agent-skills";
import { recordingCore } from "./testing";

describe("agent skills port", () => {
  test("sends agent.skills.* requests with protocol fields", async () => {
    const { core, sent } = recordingCore();
    const port = createAgentSkillsPort(core);
    await port.getStatus("s1");
    await port.reconcile("s1");
    await port.uninstall("s1");
    await port.saveSelection("s1", { mode: "all" });
    await port.saveSelection("s1", { mode: "custom", skills: ["alpha"] }, ["beta"]);

    const methods = (name: string) => sent.filter((one) => one.method === name).map((one) => one.params);
    expect(methods("agent.skills.get_status.request")).toEqual([{}]);
    expect(methods("agent.skills.reconcile.request")).toEqual([{}]);
    expect(methods("agent.skills.uninstall.request")).toEqual([{}]);
    expect(methods("agent.skills.save_selection.request")).toEqual([
      { selection: { mode: "all" } },
      { selection: { mode: "custom", skills: ["alpha"] }, confirmedRemovals: ["beta"] },
    ]);
  });
});

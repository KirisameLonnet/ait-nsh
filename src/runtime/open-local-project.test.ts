import { describe, expect, test } from "nsh/test";

import { createMockAitStore } from "@/contracts";
import type { DaemonClientPort } from "@/contracts/transport";

import { addLocalProject } from "./open-local-project";

describe("open a local directory", () => {
  test("adds the project on the Host once, also when it fails", async () => {
    const store = createMockAitStore();
    const calls: string[] = [];
    const daemon = {
      forServer: (serverId: string) => ({
        addProject: async (path: string) => {
          calls.push(`${serverId}:${path}`);
          throw new Error("lost");
        },
      }),
    } as unknown as DaemonClientPort;
    await addLocalProject(store, daemon, "host-local", "/work/repo");
    expect(calls).toEqual(["host-local:/work/repo"]);
  });
});

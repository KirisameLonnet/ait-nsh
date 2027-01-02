import { expect, test } from "nsh/test";

import { createGitPort } from "./git";

test("the first question about a Host already has its answer", () => {
  const core = { hosts: () => [{ serverId: "a", status: "online" }], onHosts: () => () => {} };
  const git = createGitPort(core as unknown as Parameters<typeof createGitPort>[0]);
  expect(git.host?.("a").online).toBe(true);
  expect(git.host?.("missing").online).toBe(false);
});

import { describe, expect, test } from "nsh/test";

import { attentionEvents, type AgentAttentionSnap } from "./attention";
import { NotificationDeduper } from "./notifications";

const snap = (status: string, updatedAt: number, ids: string[] = []): AgentAttentionSnap => ({
  status,
  updatedAt,
  permissions: ids.map((id) => ({ id, kind: "tool" })),
});

describe("agent attention", () => {
  test("an agent seen for the first time is not news", () => {
    expect(attentionEvents("s/a", undefined, snap("waiting_permission", 1, ["p1"]))).toEqual([]);
  });

  test("every finished turn notifies, not only the first of the day", () => {
    const deduper = new NotificationDeduper();
    const first = attentionEvents("s/a", snap("running", 1), snap("idle", 2));
    const second = attentionEvents("s/a", snap("running", 3), snap("idle", 4));
    expect(first.map((one) => one.reason)).toEqual(["finished"]);
    expect(deduper.claim(first[0]!.dedupKey)).toBe(true);
    expect(deduper.claim(second[0]!.dedupKey)).toBe(true);
    expect(deduper.claim(second[0]!.dedupKey)).toBe(false);
  });

  test("requests notify once, and a late-loaded one does not repeat the wait", () => {
    const asked = attentionEvents("s/a", snap("running", 1), snap("waiting_permission", 2, ["p1"]));
    expect(asked.map((one) => one.permissionId)).toEqual(["p1"]);
    expect(
      attentionEvents("s/a", snap("waiting_permission", 2), snap("waiting_permission", 2, ["p1"])),
    ).toEqual([]);
    expect(
      attentionEvents(
        "s/a",
        snap("waiting_permission", 2, ["p1"]),
        snap("waiting_permission", 3, ["p1", "p2"]),
      ).map((one) => one.permissionId),
    ).toEqual(["p2"]);
  });

  test("a failed agent and a finished one are told apart", () => {
    expect(attentionEvents("s/a", snap("running", 1), snap("error", 2))[0]?.reason).toBe("error");
    expect(attentionEvents("s/a", snap("error", 2), snap("idle", 3))).toEqual([]);
  });
});

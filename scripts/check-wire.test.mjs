import assert from "node:assert/strict";
import test from "node:test";
import { checkFrame } from "./check-wire.mjs";

const request = (method, params) => ({ kind: "request", method, requestId: "r1", params });
const cancel = "agent.cancel.request";

test("a request the schema describes passes", () => {
  assert.deepEqual(checkFrame(request(cancel, { agentId: "a", keepQueue: false })), []);
});

test("a missing field is reported", () => {
  assert.match(checkFrame(request(cancel, {})).join("\n"), /agentId/);
});

test("a misspelled or extra field is reported, though zod would drop it", () => {
  assert.deepEqual(checkFrame(request(cancel, { agentId: "a", keepqueue: true })), [
    `request ${cancel}: keepqueue: not in the schema`,
  ]);
  const nested = request("agent.message.send.request", {
    agentId: "a",
    text: "hi",
    images: [{ data: "aGk=", mimeType: "image/png", name: "x" }],
  });
  assert.match(checkFrame(nested).join("\n"), /images\.0\.name: not in the schema/);
});

test("a request id may only travel in params where it names something else", () => {
  const params = { agentId: "a", keepQueue: false, requestId: "p" };
  assert.match(checkFrame(request(cancel, params)).join("\n"), /must not carry requestId/);
});

test("an answer and a pushed event are held to the outbound schema", () => {
  const answer = { kind: "response", method: cancel, requestId: "r1", params: { ok: true } };
  assert.notDeepEqual(checkFrame(answer), []);
  const push = { kind: "push", method: "no.such.event", requestId: "", params: {} };
  assert.notDeepEqual(checkFrame(push), []);
});

test("an unknown method is reported", () => {
  assert.notDeepEqual(checkFrame(request("agent.nothing.request", {})), []);
});

import assert from "node:assert/strict";
import test from "node:test";
import { checkPullRequest } from "./adr.mjs";

const decision = (number) => ({ number, file: `ui/adr-${number}-example.md` });
const check = (options) =>
  checkPullRequest({ index: "", baseIndex: "", pullNumber: 12, baseFiles: [], ...options });

test("a new ADR takes the number of its pull request", () => {
  assert.deepEqual(check({ decisions: [decision("012")] }), []);
  assert.match(check({ decisions: [decision("011")] })[0], /renumber it to ADR-012/);
});

test("an ADR the base already has keeps its number, even when renamed", () => {
  assert.deepEqual(
    check({ decisions: [decision("003")], baseFiles: ["ui/adr-003-former-name.md"] }),
    [],
  );
});

test("the pull request that brings the first decisions keeps their baseline numbers", () => {
  assert.deepEqual(check({ decisions: [decision("001"), decision("002")], baseFiles: null }), []);
});

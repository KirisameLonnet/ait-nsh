import { expect, test } from "nsh/test";

import { createFileDocument, type UnsavedBuffer } from "./document";

/** A file on a fake host, with a way to make writes fail. */
function host(content = "one") {
  const disk = { content, revision: "r1", exists: true, offline: false, created: 0 };
  let kept: UnsavedBuffer | undefined;
  let tellUnsaved = () => {};
  const unsaved = new Promise<void>((resolve) => (tellUnsaved = resolve));
  const open = () =>
    createFileDocument({
      read: async () => {
        if (!disk.exists) throw new Error("missing");
        return { content: disk.content, revision: disk.revision, modifiedAt: 0 };
      },
      write: async (text, expected) => {
        if (disk.offline) throw new Error("offline");
        if (!disk.exists) throw new Error("missing");
        if (expected !== undefined && expected !== disk.revision) throw new Error("conflict");
        disk.content = text;
        disk.revision = `${disk.revision}+`;
        return { revision: disk.revision, modifiedAt: 0 };
      },
      exists: async () => disk.exists,
      create: async () => {
        disk.exists = true;
        disk.created += 1;
      },
      stash: {
        get: () => kept,
        put: (buffer) => (kept = buffer),
        clear: () => (kept = undefined),
      },
      onUnsaved: () => tellUnsaved(),
      autosaveMs: 60_000,
    });
  return { disk, open, unsaved, kept: () => kept };
}

test("text in conflict survives closing the editor", async () => {
  const { disk, open, unsaved, kept } = host();
  const first = open();
  await first.load();
  first.edit("mine");
  disk.content = "theirs";
  disk.revision = "r2";
  await first.checkExternal();
  expect(first.conflict()).toBe("external_modified");
  first.dispose();
  await unsaved;

  const second = open();
  await second.load();
  expect(second.content()).toBe("mine");
  expect(second.conflict()).toBe("external_modified");
  expect(disk.content).toBe("theirs");
  expect(kept()).toBe(undefined);
  await second.save(true);
  expect(disk.content).toBe("mine");
});

test("text that could not be written on close is saved after reopening", async () => {
  const { disk, open, unsaved, kept } = host();
  const first = open();
  await first.load();
  first.edit("mine");
  disk.offline = true;
  first.dispose();
  await unsaved;
  expect(kept()?.content).toBe("mine");

  disk.offline = false;
  const second = open();
  await second.load();
  expect(second.content()).toBe("mine");
  await second.save();
  expect(disk.content).toBe("mine");
});

test("a failed save is retried by the next save", async () => {
  const { disk, open } = host();
  const doc = open();
  await doc.load();
  disk.offline = true;
  doc.edit("mine");
  await doc.save();
  expect(doc.conflict()).toBe("save_error");
  disk.offline = false;
  await doc.save();
  expect(disk.content).toBe("mine");
  expect(doc.conflict()).toBe("none");
});

test("restoring a deleted file creates it first", async () => {
  const { disk, open } = host();
  const doc = open();
  await doc.load();
  disk.exists = false;
  await doc.checkExternal();
  expect(doc.conflict()).toBe("deleted");
  await doc.save(true);
  expect(disk.created).toBe(1);
  expect(disk.content).toBe("one");
});

test("auto-reloads clean buffer on external change and preserves dirty buffer", async () => {
  const { disk, open } = host("initial");
  const doc = open();
  await doc.load();

  // Clean buffer reloads automatically without conflict.
  disk.content = "updated externally";
  disk.revision = "r2";
  await doc.checkExternal();
  expect(doc.content()).toBe("updated externally");
  expect(doc.conflict()).toBe("none");

  // Dirty buffer raises conflict and does NOT overwrite user edits.
  doc.edit("my unsaved edit");
  disk.content = "newer external change";
  disk.revision = "r3";
  await doc.checkExternal();
  expect(doc.content()).toBe("my unsaved edit");
  expect(doc.conflict()).toBe("external_modified");

  // Explicit reload adopts disk content.
  await doc.load();
  expect(doc.content()).toBe("newer external change");
  expect(doc.conflict()).toBe("none");
});

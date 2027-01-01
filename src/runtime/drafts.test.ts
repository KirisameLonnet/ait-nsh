// Drafts outlive the app: what a composer holds is saved, and put back into the next one.

import type { ComposerModel } from "ait-client-core";
import { describe, expect, test } from "nsh/test";

import { createDraftStorage, type StoragePort } from "./client-state";
import type { CorePort } from "./host";
import { createInteraction } from "./interaction";

const settled = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));

function memory(initial: Record<string, string> = {}) {
  const items = { ...initial };
  const storage: StoragePort = {
    getItem: async (key) => items[key] ?? null,
    setItem: async (key, value) => void (items[key] = value),
  };
  return { items, storage };
}

/** The members of a `ComposerModel` that persistence uses. */
function model() {
  let text = "";
  let attachments: unknown[] = [];
  let listener = () => {};
  return {
    view: () => ({ text, attachments }),
    savedAttachments: () => attachments,
    onChange: (next: () => void) => {
      listener = next;
      return () => {};
    },
    setText(next: string) {
      text = next;
      listener();
    },
    attach(one: unknown) {
      attachments = [...attachments, one];
      listener();
      return "id";
    },
    clear() {
      text = "";
      attachments = [];
      listener();
    },
  };
}

function interactionOn(composer: ReturnType<typeof model>, storage: StoragePort) {
  const core = {
    host: () => ({ agent: () => ({ composer: () => composer as unknown as ComposerModel }) }),
  } as unknown as CorePort;
  const drafts = createDraftStorage(storage);
  return { drafts, interaction: createInteraction(core, drafts) };
}

describe("composer drafts", () => {
  test("text and attachments come back after a restart and go once sent", async () => {
    const store = memory();
    const first = model();
    const before = interactionOn(first, store.storage);
    before.interaction.composer("s1/a1");
    await before.drafts.loaded;
    first.setText("half a thought");
    first.attach({ kind: "wire", attachmentKind: "quote", label: "Clipboard", attachment: { text: "q" } });
    await settled();

    const second = model();
    const after = interactionOn(second, store.storage);
    after.interaction.composer("s1/a1");
    await after.drafts.loaded;
    await settled();
    expect(second.view().text).toBe("half a thought");
    expect(second.view().attachments.length).toBe(1);

    // Sending empties the composer: nothing of it stays stored.
    second.clear();
    await settled();
    expect(store.items["ait.drafts"]).toBe("{}");
  });
});

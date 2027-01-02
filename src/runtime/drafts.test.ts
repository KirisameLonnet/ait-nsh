// Drafts outlive the app: what a composer holds is saved, and put back into the next one.

import type { ComposerModel } from "ait-client-core";
import { describe, expect, test } from "nsh/test";

import {
  clearDraftText,
  hasDraftAttachments,
  hasDraftText,
  setDraftAttachmentCount,
  setDraftText,
} from "../composer/drafts";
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

  test("draft text/attachment caches isolate across hosts and release after createFromDraft", async () => {
    setDraftText("shared-draft", "host A text", "srv-a");
    setDraftAttachmentCount("shared-draft", 1, "srv-a");
    expect(hasDraftText("shared-draft", "srv-a")).toBe(true);
    expect(hasDraftAttachments("shared-draft", "srv-a")).toBe(true);
    expect(hasDraftText("shared-draft", "srv-b")).toBe(false);
    expect(hasDraftAttachments("shared-draft", "srv-b")).toBe(false);
    clearDraftText("shared-draft", "srv-a");
    expect(hasDraftText("shared-draft", "srv-a")).toBe(false);

    const store = memory();
    const draftModel = {
      ...model(),
      async create() {
        return { serverId: "srv-a", agentId: "ag-1" };
      },
    };
    const core = {
      host: () => ({
        agent: () => ({ composer: () => draftModel as unknown as ComposerModel }),
        draft: () => draftModel as unknown as ComposerModel,
      }),
    } as unknown as CorePort;
    const drafts = createDraftStorage(store.storage);
    const interaction = createInteraction(core, drafts);
    interaction.draft("srv-a", "d-leak", { cwd: "/w", provider: "codex", model: null, modeId: null });
    await drafts.loaded;
    draftModel.setText("unsent");
    expect(interaction.hasDraftContent?.("srv-a", "d-leak")).toBe(true);
    await interaction.createFromDraft("srv-a", "d-leak", "srv-a/w1", { provider: "codex", cwd: "/w" });
    // Even if the mock model retains text, createFromDraft must have evicted it from liveDrafts.
    expect(interaction.hasDraftContent?.("srv-a", "d-leak")).toBe(false);
  });
});

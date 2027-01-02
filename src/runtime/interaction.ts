// The state machines of the core behind `InteractionPort`, and the drafts that outlive the app.

import { type ComposerModel, FollowController } from "ait-client-core";

import type { InteractionPort } from "../contracts/interaction";
import type { createDraftStorage } from "./client-state";
import { toComposerAttachment } from "./daemon-agent";
import type { CorePort } from "./host";
import { bareId, key, splitKey } from "./keys";

export type DraftStorage = ReturnType<typeof createDraftStorage>;

export function createInteraction(core: CorePort, drafts: DraftStorage): InteractionPort {
  const agent = (id: string) => {
    const [serverId, agentId] = splitKey(id);
    return core.host(serverId).agent(agentId);
  };
  const kept = new Set<string>();
  const stops = new Map<string, () => void>();
  const liveDrafts = new Map<string, ComposerModel>();
  const restoredDrafts = new Set<string>();

  /** Puts the saved draft back once, then saves every change of the composer. */
  function keep(name: string, model: ComposerModel): ComposerModel {
    if (kept.has(name)) return model;
    kept.add(name);
    let restored = false;
    const save = () => drafts.put(name, { text: model.view().text, attachments: model.savedAttachments() });
    const stop = model.onChange(() => {
      if (restored) save();
    });
    stops.set(name, stop);
    void drafts.loaded.then(() => {
      if (!kept.has(name)) return;
      const saved = drafts.get(name);
      const view = model.view();
      restored = true;
      restoredDrafts.add(name);
      // What was typed before the store answered wins.
      if (saved && view.text === "" && view.attachments.length === 0) {
        for (const attachment of saved.attachments) model.attach(attachment);
        model.setText(saved.text);
      } else save();
    });
    return model;
  }

  const forgetDraft = (serverId: string, draftId: string) => {
    const name = `draft:${serverId}/${draftId}`;
    stops.get(name)?.();
    stops.delete(name);
    kept.delete(name);
    liveDrafts.delete(name);
    restoredDrafts.delete(name);
    drafts.put(name, { text: "", attachments: [] });
  };

  const draft = (serverId: string, draftId: string, config: Parameters<InteractionPort["draft"]>[2]) => {
    const name = `draft:${serverId}/${draftId}`;
    const model = keep(name, core.host(serverId).draft(draftId, config));
    liveDrafts.set(name, model);
    return model;
  };

  return {
    composer: (id) => keep(`agent:${id}`, agent(id).composer()),
    draft,
    forgetDraft,
    hasDraftContent(serverId, draftId) {
      const name = `draft:${serverId}/${draftId}`;
      const live = liveDrafts.get(name);
      if (live) {
        const view = live.view();
        if (view.text.trim().length > 0 || view.attachments.length > 0) return true;
        if (restoredDrafts.has(name)) return false;
      }
      const saved = drafts.get(name);
      if (!saved) return false;
      return saved.text.trim().length > 0 || saved.attachments.length > 0;
    },
    async createFromDraft(serverId, draftId, workspaceId, config) {
      const { modelPreset, ...sessionConfig } = config;
      const composer = draft(serverId, draftId, {
        cwd: sessionConfig.cwd,
        provider: sessionConfig.provider,
        model: sessionConfig.model ?? null,
        modeId: sessionConfig.modeId ?? null,
      });
      // `undefined` members are not part of the request; `modelPreset` sits beside `config`.
      const params = JSON.parse(
        JSON.stringify({
          workspaceId: bareId(workspaceId),
          config: sessionConfig,
          ...(modelPreset ? { modelPreset } : {}),
        }),
      ) as unknown;
      const view = await composer.create(params);
      forgetDraft(serverId, draftId);
      return key(view.serverId, view.agentId);
    },
    attachment: toComposerAttachment,
    follow: (options) => new FollowController(options),
    session: (id) => agent(id),
  };
}

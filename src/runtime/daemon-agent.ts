// Agents, prompts, the queue, approvals, side questions and subagents.

import type { AttachmentInput, QuestionAnswer } from "ait-client-core";

import type {
  Agent,
  AgentModelPresetContext,
  ComposerAttachment,
  ModelPreset,
  ModelPresetSource,
} from "../contracts/models";
import type { CreateAgentOptions, DaemonClientPort, SendPromptPayload } from "../contracts/transport";
import { isModelLocked, toAgent } from "./convert/tree";
import type { Context } from "./context";
import { failure, unsupported } from "./host";
import { key } from "./keys";
import { compact, list, num, obj, str, time } from "./wire";

function parsePresetSource(raw: unknown): ModelPresetSource | undefined {
  const s = str(raw);
  return s === "ait" || s === "global" || s === "project" ? s : undefined;
}

function parsePresetEntry(providerId: string, raw: unknown): ModelPreset {
  const one = obj(raw);
  const name = str(one.name) ?? "";
  const source = parsePresetSource(one.source);
  const featureValues =
    one.featureValues && typeof one.featureValues === "object" && !Array.isArray(one.featureValues)
      ? (one.featureValues as Record<string, unknown>)
      : undefined;
  return compact({
    id: `${providerId}:${source ?? "unknown"}:${name}`,
    name,
    providerId,
    modelId: str(one.model) ?? "",
    thinkingOptionId: str(one.thinkingOptionId),
    featureValues,
    source,
    editable: typeof one.editable === "boolean" ? one.editable : undefined,
  }) as unknown as ModelPreset;
}

type AgentActions = Pick<
  DaemonClientPort,
  | "createAgent"
  | "forkAgent"
  | "renameAgent"
  | "archiveAgent"
  | "reloadAgent"
  | "sendPrompt"
  | "cancelAgent"
  | "rewindAgent"
  | "loadOlderStream"
  | "listAgentTimelinePrompts"
  | "jumpToTimelinePrompt"
  | "exportTimeline"
  | "cancelTimelineExport"
  | "listAgentHistory"
  | "editQueuedMessage"
  | "steerQueuedMessage"
  | "removeQueuedMessage"
  | "respondPermission"
  | "checkPermissionStatus"
  | "setAgentMode"
  | "setAgentModel"
  | "setAgentSpeed"
  | "setAgentFeature"
  | "applyAgentConfig"
  | "getAgentModelPresetContext"
  | "selectAgentModelPreset"
  | "listProviderPresets"
  | "saveProviderPreset"
  | "listProviderFeatures"
  | "startBtw"
  | "cancelBtw"
  | "guideSubagent"
  | "stopSubagent"
  | "detachSubagent"
  | "archiveSubagent"
  | "listImportableSessions"
  | "importSession"
>;

/** A `data:` uri's bytes; other uris are read with `fetch`. */
async function bytesOf(uri: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(uri)).arrayBuffer());
}

/** Attachments the Host takes as they are: quotes, reviews, forge items, file and page references. */
export function toWireAttachment(attachment: ComposerAttachment): AttachmentInput | null {
  const text = (title: string, body: string) => ({ type: "text", mimeType: "text/plain", title, text: body });
  switch (attachment.kind) {
    case "quote":
      return {
        kind: "wire",
        attachmentKind: "quote",
        label: attachment.sourceLabel,
        attachment: text(attachment.sourceLabel, attachment.text),
      };
    case "review":
      return {
        kind: "wire",
        attachmentKind: "review",
        label: "Review",
        attachment: text(
          "Review comments",
          attachment.comments.map((one) => `${one.path}:${one.line} (${one.side}): ${one.body}`).join("\n"),
        ),
      };
    case "forge_item": {
      const item = attachment.item;
      const pr = item.kind === "change_request";
      return {
        kind: "wire",
        attachmentKind: "forge",
        label: `#${item.number} ${item.title}`,
        attachment: {
          type: pr ? "forge_change_request" : "forge_issue",
          mimeType: pr ? "application/paseo-forge-change-request" : "application/paseo-forge-issue",
          forge: item.forge ?? "github",
          number: item.number,
          title: item.title,
          url: item.url,
          body: item.body ?? undefined,
        },
      };
    }
    case "browser_element": {
      const { selector, tagName, textExcerpt, note } = attachment.annotation;
      return {
        kind: "wire",
        attachmentKind: "browser_element",
        label: selector,
        attachment: text(selector, [`<${tagName}> ${selector}`, textExcerpt, note].filter(Boolean).join("\n")),
      };
    }
    case "file": {
      const range = attachment.lineStart ? `:${attachment.lineStart}-${attachment.lineEnd ?? attachment.lineStart}` : "";
      return {
        kind: "wire",
        attachmentKind: "workspace_file",
        label: attachment.name,
        attachment: text(attachment.name, `${attachment.path}${range}`),
      };
    }
    case "image":
      return null;
  }
}

/** An attachment of the UI as a composer takes it; `file` holds the bytes of a picked one. */
export async function toComposerAttachment(
  attachment: ComposerAttachment,
  file?: File,
): Promise<AttachmentInput | null> {
  if (attachment.kind === "image") {
    const bytes = file ? new Uint8Array(await file.arrayBuffer()) : await bytesOf(attachment.uri);
    return { kind: "image", name: attachment.name, mime: attachment.mimeType ?? "image/png", bytes };
  }
  if (attachment.kind === "file" && file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { kind: "file", name: attachment.name, mime: file.type || "application/octet-stream", bytes };
  }
  return toWireAttachment(attachment);
}

export function createAgentActions(context: Context): AgentActions {
  const { send, target, agent, workspace, session } = context;

  async function createAgent(
    workspaceId: string,
    opts: CreateAgentOptions = {},
    attachments?: unknown[],
  ): Promise<Agent> {
    const place = workspace(workspaceId);
    let provider = opts.providerId;
    if (!provider) {
      const answer = await send(place.serverId, "provider.snapshot.get.request", { cwd: place.directory });
      provider = str(
        obj(list(answer.entries).find((one) => obj(one).status === "ready" && obj(one).enabled !== false)).provider,
      );
    }
    if (!provider) throw failure("core_invalid_input", "No agent provider is available on this Host.");
    const params = JSON.parse(
      JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        workspaceId: place.workspaceId,
        config: {
          provider,
          cwd: place.directory,
          model: opts.modelId,
          modeId: opts.modeId,
          thinkingOptionId: opts.thinkingOptionId,
          featureValues: opts.speedOptionId
            ? { ...opts.featureValues, fast_mode: opts.speedOptionId === "fast" }
            : opts.featureValues,
          title: opts.title,
        },
        ...(opts.modelPreset
          ? {
              modelPreset: {
                name: opts.modelPreset.name,
                source: opts.modelPreset.source,
                baseFeatureValues: opts.modelPreset.baseFeatureValues,
                ...(opts.modelPreset.baseThinkingOptionId !== undefined
                  ? { baseThinkingOptionId: opts.modelPreset.baseThinkingOptionId }
                  : {}),
              },
            }
          : {}),
        attachments,
      }),
    ) as unknown;
    return toAgent(await context.host(place.serverId).createAgent(params));
  }

  /** The id of the message that started the turn: the core rewinds and forks by message. */
  function messageOfTurn(agentId: string, turnId: string): string | undefined {
    for (const row of session(agentId).timeline().rows) {
      if (
        row.body.kind === "user_message" &&
        (row.turnId === turnId || row.id === turnId || row.body.messageId === turnId)
      ) {
        return row.body.messageId ?? undefined;
      }
    }
    return undefined;
  }

  const pendingOf = (agentId: string, requestId: string) =>
    session(agentId)
      .screen()
      .permissions.find((one) => one.requestId === requestId);

  const childOf = (parentAgentId: string, subagentId: string) => {
    const [serverId, parent] = target(parentAgentId);
    return { serverId, parent, child: target(subagentId)[1] };
  };

  const update = (agentId: string, method: string, params: Record<string, unknown> = {}) => {
    const [serverId, id] = target(agentId);
    return send(serverId, method, { agentId: id, ...params });
  };
  const cancelledExports = new Set<string>();

  return {
    createAgent: (workspaceId, opts) => createAgent(workspaceId, opts),
    async forkAgent(agentId, opts) {
      const source = agent(agentId);
      const [serverId, id] = target(agentId);
      const boundaryMessageId = opts?.turnId ? messageOfTurn(agentId, opts.turnId) : undefined;
      const fork = await send(serverId, "agent.fork_context.request", { agentId: id, boundaryMessageId });
      let workspaceId = source.workspaceId;
      if (!workspaceId) throw failure("not_found", "The agent has no workspace.");
      if (opts?.newWorkspace) {
        const from = workspace(key(serverId, workspaceId));
        const created = await send(serverId, "workspace.create.request", {
          idempotencyKey: crypto.randomUUID(),
          source: { kind: "worktree", projectId: from.projectId, cwd: from.directory, action: "branch-off" },
        });
        workspaceId = str(obj(created.workspace).id) ?? null;
        if (!workspaceId) throw failure("host_rejected", "The workspace was not created.");
        // The tree shows the new workspace later; the answer already has what is needed.
        return toAgent(
          await context.host(serverId).createAgent({
            idempotencyKey: crypto.randomUUID(),
            workspaceId,
            config: { provider: source.provider, cwd: str(obj(created.workspace).workspaceDirectory) },
            ...(fork.attachment ? { attachments: [fork.attachment] } : {}),
          }),
        );
      }
      return createAgent(
        key(serverId, workspaceId),
        { providerId: source.provider, modelId: source.model ?? undefined },
        fork.attachment ? [fork.attachment] : undefined,
      );
    },
    async renameAgent(agentId, title) {
      await update(agentId, "agent.update.request", { name: title });
    },
    async archiveAgent(agentId) {
      await update(agentId, "agent.archive.request");
    },
    async reloadAgent(agentId) {
      await update(agentId, "agent.refresh.request");
    },
    async sendPrompt(agentId, payload: SendPromptPayload) {
      const composer = session(agentId).composer();
      const [serverId] = target(agentId);
      const attached: string[] = [];
      try {
        for (const one of payload.attachments ?? []) {
          let input = toWireAttachment(one);
          const file = payload.attachmentFiles?.[one.id];
          if (one.kind === "image") {
            const bytes = file ? new Uint8Array(await file.arrayBuffer()) : await bytesOf(one.uri);
            input = { kind: "image", name: one.name, mime: one.mimeType ?? "image/png", bytes };
          } else if (one.kind === "file" && file) {
            const answer = obj(
              await context.host(serverId).upload({
                name: one.name,
                mime: file.type || "application/octet-stream",
                bytes: new Uint8Array(await file.arrayBuffer()),
              }),
            );
            if (!answer.file) throw failure("upload_failed", str(answer.error) ?? "The Host did not keep the file.");
            input = { kind: "wire", attachmentKind: "file", label: one.name, attachment: answer.file };
          }
          if (input) attached.push(composer.attach(input));
        }
        composer.setText(payload.text);
        await composer.submit(payload.mode === "send" ? undefined : payload.mode);
      } catch (error) {
        // The caller keeps the draft: nothing may stay behind for the next prompt.
        for (const id of attached) composer.detach(id);
        composer.setText("");
        throw error;
      }
    },
    async cancelAgent(agentId, opts) {
      await session(agentId).stop(opts?.keepQueue);
    },
    async rewindAgent(agentId, turnId, scope) {
      const messageId = messageOfTurn(agentId, turnId);
      if (!messageId) throw failure("not_found", "This turn has no message to rewind to.");
      await session(agentId).rewind(messageId, scope);
    },
    async loadOlderStream(agentId) {
      const one = session(agentId);
      if (!one.timeline().hasOlder) return;
      await new Promise<void>((resolve) => {
        let started = false;
        // Registered before the request, so the change to `loadingOlder` is not missed.
        const stop = one.onTimeline((patch) => {
          started ||= patch.loadingOlder;
          if (!patch.loadingOlder) {
            stop();
            resolve();
          }
        });
        one.loadOlder();
        if (!started && !one.timeline().loadingOlder) {
          stop();
          resolve();
        }
      });
    },
    async listAgentTimelinePrompts(agentId) {
      const [serverId, id] = target(agentId);
      const answer = await send(serverId, "agent.timeline.list_prompts.request", { agentId: id });
      const err = str(answer.error);
      if (err) throw failure("timeline_unavailable", err);
      const epoch = str(answer.epoch) ?? "";
      const prompts = list(answer.prompts)
        .map((raw) => {
          const entry = obj(raw);
          const seq = num(entry.seq);
          if (seq === undefined) return null;
          return {
            seq,
            timestamp: str(entry.timestamp) ?? "",
            preview: str(entry.preview) ?? "",
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      return { epoch, prompts };
    },
    async jumpToTimelinePrompt(agentId, jumpTarget) {
      return await session(agentId).revealPrompt(jumpTarget.epoch, jumpTarget.seq);
    },
    async exportTimeline(agentId, options) {
      const [serverId, id] = target(agentId);
      const downloadId = options.downloadId ?? crypto.randomUUID();
      const answer = await send(serverId, "agent.timeline.export.request", {
        agentId: id,
        format: options.format,
        scope: options.scope,
      });
      const token = str(answer.token);
      if (!token) throw failure("host_rejected", "The Host did not return an export token.");
      if (cancelledExports.has(downloadId)) {
        cancelledExports.delete(downloadId);
        await send(serverId, "agent.timeline.export.cancel.request", {
          agentId: id,
          token,
        }).catch(() => undefined);
        throw failure("core_cancelled", "Export cancelled.");
      }
      const fileName =
        str(answer.fileName) ??
        `${id}-${options.scope}.${options.format === "html" ? "html" : "md"}`;
      const mimeType =
        str(answer.mimeType) ?? (options.format === "html" ? "text/html" : "text/markdown");
      const size = num(answer.size) ?? 0;
      const entries = num(answer.entries) ?? 0;
      const expiresAt = str(answer.expiresAt);
      const host = context.host(serverId);
      try {
        const saved = await host.downloadArtifact(
          downloadId,
          token,
          fileName,
          size,
          options.onProgress
            ? (progress) =>
                options.onProgress?.({
                  bytesWritten: progress.done,
                  totalBytes: progress.total,
                })
            : undefined,
        );
        return {
          format: options.format,
          scope: options.scope,
          fileName,
          mimeType,
          content: "",
          path: saved.path,
          size: saved.size,
          token,
          expiresAt,
          entries,
        };
      } catch (error) {
        await send(serverId, "agent.timeline.export.cancel.request", {
          agentId: id,
          token,
        }).catch(() => undefined);
        throw error;
      } finally {
        cancelledExports.delete(downloadId);
      }
    },
    async cancelTimelineExport(agentId, token, downloadId) {
      const [serverId, id] = target(agentId);
      if (downloadId) {
        cancelledExports.add(downloadId);
        context.host(serverId).cancelDownload(downloadId);
      }
      if (token) {
        await send(serverId, "agent.timeline.export.cancel.request", {
          agentId: id,
          token,
        }).catch(() => undefined);
      }
    },
    async listAgentHistory(opts) {
      const serverId = context.server(opts?.serverId);
      const answer = await send(serverId, "agent.history.get.request", {
        ...(opts?.search ? { search: opts.search } : {}),
        sort: [{ key: "updated_at", direction: "desc" }],
        page: {
          limit: Math.min(200, Math.max(1, opts?.limit ?? 100)),
          ...(opts?.cursor ? { cursor: opts.cursor } : {}),
        },
      });
      const pageInfo = obj(answer.pageInfo);
      const entries = list(answer.entries).map((raw) => {
        const row = obj(raw);
        const rawAgent = obj(row.agent);
        const rawProject = obj(row.project);
        const id = str(rawAgent.id) ?? "";
        const wsId = str(rawAgent.workspaceId) ?? "";
        const archivedAt = time(rawAgent.archivedAt);
        const rawStatus = str(rawAgent.status);
        const status =
          archivedAt != null
            ? "archived"
            : rawStatus === "running"
              ? "running"
              : rawStatus === "waiting_permission" || rawStatus === "requires_attention"
                ? "waiting_permission"
                : rawStatus === "error" || rawStatus === "failed"
                  ? "error"
                  : rawStatus === "closed"
                    ? "closed"
                    : "idle";
        const pendingCount =
          list(rawAgent.pendingPermissions).length || num(rawAgent.pendingPermissionCount) || 0;
        return {
          id: key(serverId, id),
          serverId,
          workspaceId: wsId ? key(serverId, wsId) : "",
          title: str(rawAgent.title) ?? "Agent",
          status: status as Agent["status"],
          providerId: str(rawAgent.provider) ?? "",
          modelId: str(rawAgent.model) ?? "",
          cwd: str(rawAgent.cwd) ?? "",
          projectName: str(rawProject.projectDisplayName) ?? str(rawProject.projectName),
          workspaceName: str(rawProject.workspaceName) ?? str(rawAgent.workspaceTitle),
          branch: str(obj(rawProject.checkout).currentBranch),
          ...(pendingCount > 0 ? { pendingPermissionCount: pendingCount } : {}),
          archivedAt,
          createdAt: time(rawAgent.createdAt) ?? 0,
          updatedAt: time(rawAgent.updatedAt) ?? time(rawAgent.createdAt) ?? 0,
        };
      });
      return {
        entries,
        hasMore: pageInfo.hasMore === true,
        nextCursor: str(pageInfo.nextCursor),
        searchTruncated: answer.searchTruncated === true,
      };
    },
    async editQueuedMessage(agentId, queuedId, text) {
      const one = session(agentId);
      one.beginQueueEdit(queuedId);
      one.setQueueEdit(queuedId, text);
      await one.endQueueEdit(queuedId, true);
    },
    async steerQueuedMessage(agentId, queuedId) {
      await session(agentId).steerQueued(queuedId);
    },
    async removeQueuedMessage(agentId, queuedId) {
      await session(agentId).withdrawQueued(queuedId);
    },
    async respondPermission(agentId, requestId, response) {
      const one = session(agentId);
      const actionId = str(response.actionId);
      if (actionId) {
        await one.answerPermission(requestId, actionId, str(response.message));
        return;
      }
      // Dismissal first: dismissing an empty question also carries `answers`.
      if (response.dismissedEmpty === true || (response.decision === "deny" && response.reason === "dismissed")) {
        await one.dismissQuestion(requestId);
        return;
      }
      if (response.answers !== undefined) {
        const flow = one.question(requestId);
        if (!flow) throw failure("not_found", "This request has no questions.");
        const questions = flow.view().questions;
        const answers: QuestionAnswer[] = Object.entries(obj(response.answers)).map(([at, values]) => {
          const question = questions[Number(at)];
          if (!question) throw failure("core_invalid_input", `Unknown question ${at}.`);
          const options: number[] = [];
          const other: string[] = [];
          for (const value of list(values).map(String)) {
            const index = /^\d+$/.test(value) ? Number(value) : -1;
            if (index >= 0 && index < question.options.length) options.push(index);
            else other.push(value);
          }
          return { name: question.name, options, other: other.length > 0 ? other.join(", ") : null };
        });
        await one.answerQuestion(requestId, answers);
        return;
      }
      const behavior = response.decision === "deny" ? "deny" : "allow";
      const action = pendingOf(agentId, requestId)?.actions.find((entry) => entry.behavior === behavior);
      if (!action) throw failure("not_found", "The request is no longer pending.");
      await one.answerPermission(requestId, action.id, str(response.message));
    },
    async checkPermissionStatus(agentId, requestId) {
      await session(agentId).checkPermission(requestId);
      return pendingOf(agentId, requestId) ? "pending" : "resolved";
    },
    async setAgentMode(agentId, modeId) {
      await update(agentId, "agent.mode.set.request", { modeId });
    },
    async setAgentModel(agentId, providerId, modelId, thinkingOptionId) {
      const current = agent(agentId);
      if (providerId && providerId !== current.provider) throw unsupported("Changing the provider of an agent");
      const exitingPreset = obj(current.wire).hasSelectedModelPreset === true;
      // A new thinking level for the model in use changes no model unless exiting a preset.
      if (modelId !== current.model || exitingPreset) {
        if (isModelLocked(current)) {
          throw failure("core_unsupported", "The model cannot be changed after a codex-cloud session has started.");
        }
        await update(agentId, "agent.model.set.request", { modelId });
      }
      if (thinkingOptionId !== undefined) {
        await update(agentId, "agent.thinking.set.request", { thinkingOptionId });
      }
    },
    async setAgentSpeed(agentId, speedOptionId) {
      await update(agentId, "agent.feature.set.request", { featureId: "fast_mode", value: speedOptionId === "fast" });
    },
    async setAgentFeature(agentId, featureId, value) {
      await update(agentId, "agent.feature.set.request", { featureId, value });
    },
    async applyAgentConfig(agentId, config) {
      const answer = await update(agentId, "agent.config.apply.request", {
        config: JSON.parse(JSON.stringify(config)),
      });
      if (answer.accepted === false) {
        throw failure("host_rejected", str(answer.error) ?? "Could not update agent configuration.");
      }
    },
    async getAgentModelPresetContext(agentId): Promise<AgentModelPresetContext> {
      const answer = await update(agentId, "agent.model_preset.context.request");
      const provider = str(answer.provider) ?? "";
      const rawSelected = answer.selectedModelPreset ? obj(answer.selectedModelPreset) : null;
      const selectedName = rawSelected ? str(rawSelected.name) : undefined;
      const selectedSource = rawSelected ? parsePresetSource(rawSelected.source) : undefined;
      return {
        agentId: str(answer.agentId) ?? agentId,
        provider,
        presets: list(answer.presets).map((raw) => parsePresetEntry(provider, raw)),
        selectedModelPreset:
          selectedName && selectedSource ? { name: selectedName, source: selectedSource } : null,
        selectedAvailable: answer.selectedAvailable !== false,
        error: str(answer.error) ?? null,
      };
    },
    async selectAgentModelPreset(agentId, preset) {
      const answer = await update(agentId, "agent.model_preset.select.request", {
        name: preset.name,
        source: preset.source,
      });
      if (answer.accepted === false) {
        throw failure("host_rejected", str(answer.error) ?? "Could not select model preset.");
      }
    },
    async listProviderPresets(serverId, providerId, cwd) {
      const sid = context.server(serverId);
      const answer = await send(sid, "provider.presets.list.request", {
        provider: providerId,
        ...(cwd ? { cwd } : {}),
      });
      return {
        presets: list(answer.presets).map((raw) => parsePresetEntry(providerId, raw)),
        error: str(answer.error) ?? null,
      };
    },
    async saveProviderPreset(serverId, providerId, preset, opts) {
      const sid = context.server(serverId);
      const answer = await send(sid, "provider.presets.save.request", {
        provider: providerId,
        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
        preset: JSON.parse(
          JSON.stringify({
            name: preset.name,
            model: preset.model,
            ...(preset.thinkingOptionId ? { thinkingOptionId: preset.thinkingOptionId } : {}),
            ...(preset.featureValues && Object.keys(preset.featureValues).length > 0
              ? { featureValues: preset.featureValues }
              : {}),
          }),
        ),
        ...(opts?.original ? { original: opts.original } : {}),
      });
      const err = str(answer.error);
      if (err) throw failure("host_rejected", err);
    },
    async listProviderFeatures(draft) {
      const answer = await send(context.server(), "provider.features.list.request", {
        draftConfig: {
          provider: draft.providerId,
          cwd: draft.cwd ?? "~",
          model: draft.modelId,
          modeId: draft.modeId,
          thinkingOptionId: draft.thinkingOptionId,
          featureValues: draft.featureValues,
        },
      });
      return list(answer.features) as never;
    },
    async startBtw(agentId, prompt) {
      const requestId = crypto.randomUUID();
      // `requestId` is the ask's own idempotency key, part of the params.
      const answer = await update(agentId, "agent.side_question.ask.request", { requestId, question: prompt });
      if (answer.receipt === "rejected") throw failure("host_rejected", str(answer.reason) ?? "The question was refused.");
      return str(answer.recordId) ?? requestId;
    },
    async cancelBtw(agentId, btwId) {
      await update(agentId, "agent.side_question.cancel.request", { recordId: btwId });
    },
    async guideSubagent(parentAgentId, subagentId, text) {
      const { serverId, parent, child } = childOf(parentAgentId, subagentId);
      await send(serverId, "agent.subagents.guide.request", { parentAgentId: parent, childAgentId: child, message: text });
    },
    async stopSubagent(parentAgentId, subagentId) {
      const { serverId, parent, child } = childOf(parentAgentId, subagentId);
      await send(serverId, "agent.subagents.stop.request", { parentAgentId: parent, childAgentId: child });
    },
    async detachSubagent(_parentAgentId, subagentId) {
      await update(subagentId, "agent.detach.request");
    },
    async archiveSubagent(_parentAgentId, subagentId) {
      await update(subagentId, "agent.archive.request");
    },
    async listImportableSessions(opts) {
      const answer = await send(context.server(), "provider.sessions.recent.list.request", {
        cwd: opts?.cwd,
        providers: opts?.providerIds,
        query: opts?.query,
        limit: opts?.limit,
      });
      return {
        entries: list(answer.entries).map((raw) => {
          const one = obj(raw);
          return {
            providerId: str(one.providerId) ?? "",
            providerLabel: str(one.providerLabel),
            providerHandleId: str(one.providerHandleId) ?? "",
            cwd: str(one.cwd) ?? "",
            title: str(one.title) ?? str(one.firstPromptPreview) ?? "Session",
            lastPrompt: str(one.lastPromptPreview),
            updatedAt: Date.parse(str(one.lastActivityAt) ?? "") || 0,
          };
        }),
        filteredAlreadyImportedCount: answer.filteredAlreadyImportedCount as number | undefined,
        providerErrors: list(answer.providerErrors).map((raw) => ({
          providerId: str(obj(raw).provider) ?? "",
          message: str(obj(raw).message) ?? "",
        })),
      };
    },
    async importSession(input) {
      const workspaceTarget = input.workspaceId ? target(input.workspaceId) : null;
      if (context.scope && workspaceTarget && workspaceTarget[0] !== context.scope) {
        throw failure(
          "core_invalid_input",
          `Workspace ${input.workspaceId} does not belong to Host ${context.scope}.`,
        );
      }
      const serverId = context.server(workspaceTarget?.[0]);
      const bareWorkspaceId = workspaceTarget?.[1];
      const answer = await send(serverId, "agent.import.request", {
        providerId: input.providerId,
        providerHandleId: input.providerHandleId,
        sessionId: input.sessionId,
        cwd: input.cwd,
        workspaceId: bareWorkspaceId,
      });
      const imported = obj(answer.agent);
      const id = str(imported.id) ?? str(answer.agentId) ?? "";
      return {
        id: key(serverId, id),
        serverId,
        workspaceId: str(imported.workspaceId)
          ? key(serverId, str(imported.workspaceId)!)
          : bareWorkspaceId
            ? key(serverId, bareWorkspaceId)
            : "",
        title: str(imported.title) ?? "Imported session",
        status: "idle",
        providerId: input.providerId,
        modelId: str(imported.model) ?? "",
        modeId: str(imported.currentModeId) ?? "",
        unread: false,
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
  };
}

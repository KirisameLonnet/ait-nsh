import type { ComposerAction, DraftConfig, SendBehavior } from "ait-client-core";
import type { ViewProps } from "nsh";
import { mayWrite } from "@/hosts";
import {
  batch,
  computed,
  effect,
  keymap,
  linkedSignal,
  platform,
  signal,
  split,
  Text,
  token,
  untracked,
  View,
} from "nsh";
import { Input as MessageInput } from "nsh/base";

import type { ComposerAttachment, ComposerPort, DraftAgentConfig, StreamItem } from "@/contracts";
import { AitStoreContext, DaemonClientContext, InteractionContext } from "@/contracts";
import { DESKTOP_TOKENS, designTokens, isMobileLayout } from "@/theme";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  FloatingChrome,
  IconButton,
  Input,
  RoundButton,
  tooltipBubble,
} from "@/ui";
import { DictationOverlay, RealtimeVoiceBar, VoiceControlsContext, type VoiceControlsPort } from "@/voice";

import { AgentControls } from "./AgentControls";
import {
  ATTACHMENT_MAX_BYTES,
  AttachmentMenu,
  AttachmentsTray,
  fileAttachment,
  releaseAttachment,
} from "./AttachmentsTray";
import { ContextWindowMeter } from "./ContextWindowMeter";
import {
  attachmentSource,
  composerAttachmentFile,
  dictationOwner,
  forgetAttachmentFile,
  realtimeOwner,
  rememberSource,
  setDictationOwner,
  setDraftAttachmentCount,
  setDraftText,
  setRealtimeOwner,
} from "./drafts";
import { createField } from "./field";
import { ArrowUpIcon, MicIcon, StopIcon, WaveIcon } from "./icons";
import {
  hideComposerFailure,
  isNewSendFailure,
  showComposerFailure,
  showComposerFailureLine,
  sideQuestionFailure,
} from "./failure";
import { draftModeId, isAgentBusy, resolveComposerToolbarLayout, SEND_BEHAVIOR_LABEL } from "./logic";
import { readLocalFiles } from "./local-files";
import { CapsuleDock, type TodoItem } from "./CapsuleDock";
import { Suggestions } from "./Suggestions";

/** A send the Host never confirmed: the text stays and nothing is sent again by itself. */
const UNCONFIRMED = new Set(["core_connection_lost", "core_timeout"]);


function collectAttachmentFiles(
  attachments: readonly ComposerAttachment[],
): Readonly<Record<string, File>> | undefined {
  let files: Record<string, File> | undefined;
  for (const attachment of attachments) {
    const file = composerAttachmentFile(attachment.id);
    if (file) {
      if (!files) files = {};
      files[attachment.id] = file;
    }
  }
  return files;
}

export interface ComposerCustomSubmitPayload {
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly attachmentFiles?: Readonly<Record<string, File>>;
  readonly providerId: string;
  readonly draftConfig: DraftAgentConfig;
  readonly clear: () => void;
}

export interface ComposerBarProps extends ViewProps {
  agentId?: string;
  draftId?: string;
  serverId?: string;
  workspaceId?: string;
  /** Overrides workspace path for `@` file mentions and `/` commands before a workspace exists. */
  cwd?: string;
  /** Custom placeholder when the default message placeholder does not fit (e.g. terminal launch). */
  placeholder?: string;
  /** Allows submitting an empty draft (e.g. creating a workspace without an initial prompt). */
  allowEmptySubmit?: boolean;
  /** Hides attachment menu, model/mode controls, context meter, and voice controls (e.g. terminal launch). */
  hideAgentControls?: boolean;
  /** Custom accessibility label / tooltip for the submit button. */
  submitLabel?: string;
  /** External submitting state (e.g. workspace creation in progress). */
  submitting?: boolean;
  /** Intercepts submit to handle custom creation flows (such as New Workspace). */
  onCustomSubmit?: (payload: ComposerCustomSubmitPayload) => Promise<void> | void;
  draftSeed?: () => string | null;
  clearDraftSeed?: () => void;
  openBtw?: () => void;
  onAgentCreated?: (agentId: string) => void;
  /** A message was sent from this composer. */
  onSent?: () => void;
  /** The height of the message box alone, without the capsules and notices above it. */
  onBoxHeight?: (height: number) => void;
  /** Without it the dictation and realtime voice buttons are hidden. */
  voice?: VoiceControlsPort;
  /** `/exit`; defaults to closing the workspace's active panel. */
  onExit?: () => void;
  onTakePhoto?: () => Promise<File | null>;
  onPickBrowserElement?: () => void;
  onFastModeChange?: (fast: boolean) => void;
}

/**
 * The whole bottom dock of an agent or draft tab: TODO capsule, subagent pill, queue,
 * voice bar and the floating input. The draft, completion, history, attachments and sending
 * are the core's `ComposerModel`; this draws it.
 */
export function ComposerBar(props: ComposerBarProps) {
  const [own, rest] = split(props, [
    "agentId",
    "draftId",
    "serverId",
    "workspaceId",
    "cwd",
    "placeholder",
    "allowEmptySubmit",
    "hideAgentControls",
    "submitLabel",
    "submitting",
    "onCustomSubmit",
    "draftSeed",
    "clearDraftSeed",
    "onSent",
    "onBoxHeight",
    "openBtw",
    "onAgentCreated",
    "voice",
    "onExit",
    "onTakePhoto",
    "onPickBrowserElement",
    "onFastModeChange",
    "class",
  ]);
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const interaction = InteractionContext();
  const ctxVoice = VoiceControlsContext();
  const voicePort = () => own.voice ?? ctxVoice;

  const fullscreen = signal(false);
  const finishingDictation = signal(false);
  const preparing = signal(0);
  const composerWidth = signal(0);
  const toolbar = computed(() => resolveComposerToolbarLayout(composerWidth()));

  // Local state resets on an agent/draft switch only, not whenever the caller's expression re-runs.
  const composerKey = computed(() => own.agentId ?? own.draftId ?? "");
  const isDraft = () => !own.agentId && !!own.draftId;
  const currentScope = () => ({
    serverId: serverId() || undefined,
    workspaceId: workspaceId() || undefined,
    agentId: own.agentId,
  });
  const fail = (title: string, cause?: unknown) =>
    showComposerFailure(composerKey(), title, cause, currentScope());
  /** From the controls, which say what failed and why in one line. */
  const failLine = (message: string) =>
    showComposerFailureLine(composerKey(), message, currentScope());
  const dictating = () =>
    (store.dictationState().active || !!store.dictationState().error) &&
    (dictationOwner() ?? composerKey()) === composerKey();

  const agent = computed(() =>
    own.agentId ? (store.agentById(own.agentId, own.serverId) ?? null) : null,
  );
  const serverId = () => agent()?.serverId ?? own.serverId ?? store.activeServerId() ?? "";
  const workspaceId = () => agent()?.workspaceId ?? own.workspaceId ?? store.activeWorkspaceId() ?? "";
  const workspace = () => store.workspaces().find((w) => w.id === workspaceId());
  const readOnly = () => {
    const held = workspace();
    const method = agent() ? "agent.message.send.request" : "agent.create.request";
    return (held !== undefined && !mayWrite(store, held, method)) || (!agent() && !isDraft());
  };
  const features = () => store.hostSnapshot(serverId())?.features;
  const clientForHost = (srvId = serverId()) =>
    srvId && srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;

  // --- the core's composer -------------------------------------------------

  const draftProvider = () => {
    const chosen = own.draftId ? store.draftConfig(own.draftId).providerId : undefined;
    if (chosen) return chosen;
    const all = store.providers(serverId());
    return (all.find((p) => p.enabled && p.models.length > 0) ?? all[0])?.id ?? "";
  };
  const draftMode = (selected: string | undefined) => {
    const providerId = draftProvider();
    return draftModeId(store.providers(serverId()).find((p) => p.id === providerId), selected);
  };
  // A string, so that an unrelated change of the store does not reach the core.
  const completionConfig = computed(() => {
    if (!isDraft() || !own.draftId) return "";
    const chosen = store.draftConfig(own.draftId);
    const config: DraftConfig = {
      cwd: own.cwd ?? workspace()?.path ?? "",
      provider: draftProvider(),
      model: chosen.modelId ?? null,
      modeId: draftMode(chosen.modeId) ?? null,
    };
    return JSON.stringify(config);
  });
  const port = computed<ComposerPort | null>(() => {
    const id = composerKey();
    const host = isDraft() ? serverId() : "";
    if (!interaction || !id || readOnly()) return null;
    return untracked(() => {
      try {
        return isDraft()
          ? interaction.draft(host, id, JSON.parse(completionConfig()) as DraftConfig)
          : interaction.composer(id);
      } catch (cause) {
        console.warn(`No composer: ${String(cause)}`);
        return null;
      }
    });
  });
  // A changed directory, provider or model is taken over by the draft.
  effect(() => {
    const config = completionConfig();
    if (!config || !interaction || !own.draftId) return;
    const id = own.draftId;
    untracked(() => interaction.draft(serverId(), id, JSON.parse(config) as DraftConfig));
  });

  const field = createField(port, (action) => run(action));
  effect(() => {
    const id = own.draftId;
    const view = field.view();
    if (!isDraft() || !id || !view) return;
    const srv = serverId() || undefined;
    setDraftText(id, field.text(), srv);
    setDraftAttachmentCount(id, view.attachments.length, srv);
  });
  const sending = () => field.view()?.sending === true || own.submitting === true;
  const running = () => isAgentBusy(agent()?.status);
  // A draft cannot name a provider before the Host's list has arrived (the original's
  // `isModelLoading`).
  const providersPending = () => {
    if (!isDraft() || own.hideAgentControls) return false;
    const id = draftProvider();
    if (!id) return store.resourceState?.("providers", serverId())?.status === "loading";
    return store.providers(serverId()).find((one) => one.id === id)?.loading === true;
  };
  const canSend = () => {
    if (readOnly() || preparing() > 0 || providersPending() || own.submitting === true) return false;
    if (own.onCustomSubmit) {
      if (own.allowEmptySubmit) return true;
      if (port()) return field.view()?.canSubmit === true;
      return field.text().trim().length > 0 || store.composerAttachments(composerKey(), serverId() || undefined).length > 0;
    }
    return field.view()?.canSubmit === true;
  };
  // The core does not push the agent's state into the view, so it is read again with it.
  const primary = computed<SendBehavior | null>(() => {
    field.view();
    agent();
    store.settings().defaultSendBehavior;
    if (own.agentId) store.pendingPermissions(own.agentId, serverId() || undefined);
    const current = port();
    return current ? untracked(() => current.view().primary) : null;
  });
  const sendLabel = () => {
    if (own.submitLabel) return own.submitLabel;
    const behavior = primary();
    return running() && behavior ? SEND_BEHAVIOR_LABEL[behavior] : "Send";
  };
  const sendError = computed(() => {
    const failure = field.view()?.error;
    if (!failure) return "";
    return UNCONFIRMED.has(failure.code)
      ? "Not confirmed by the Host: It may have been sent. Check the conversation before sending again."
      : `Not sent: ${failure.message}`;
  });
  effect(() => {
    const failure = sendError();
    const key = composerKey();
    const scope = currentScope();
    untracked(() => {
      if (isNewSendFailure(key, failure)) {
        queueMicrotask(() => showComposerFailureLine(key, failure, scope));
      }
    });
  });

  const known = new Map<string, string>();
  /** The argument of the command just completed, until it is typed. */
  const hint = computed(() => {
    for (const item of field.view()?.suggestions?.items ?? []) {
      if (item.kind === "command" && item.argumentHint) known.set(item.name, item.argumentHint);
    }
    const name = /^\/(\S+) $/.exec(field.text())?.[1];
    return (name && known.get(name)) || null;
  });

  const tailTodoCache = new WeakMap<readonly StreamItem[], readonly TodoItem[]>();

  // Latest agent TODO list for the compact `k/n tasks` pill.
  const latestTodos = computed<readonly TodoItem[]>(() => {
    const id = own.agentId;
    if (!id) return [];
    const stream = store.streamForAgent(id, serverId() || undefined);
    for (let i = stream.head.length - 1; i >= 0; i -= 1) {
      const item = stream.head[i];
      if (item?.kind === "todo_list") return item.items;
    }
    let cached = tailTodoCache.get(stream.tail);
    if (cached === undefined) {
      cached = [];
      for (let i = stream.tail.length - 1; i >= 0; i -= 1) {
        const item = stream.tail[i];
        if (item?.kind === "todo_list") {
          cached = item.items;
          break;
        }
      }
      tailTodoCache.set(stream.tail, cached);
    }
    return cached;
  });

  // Inline follow-up prompt suggestion (accepted via Tab when draft is empty).
  const promptSuggestion = computed<string | null>(() => {
    if (readOnly() || field.text().length > 0 || (field.view()?.attachments.length ?? 0) > 0) return null;
    const current = agent();
    const suggestion = current?.promptSuggestion?.trim();
    if (!suggestion) return null;
    const provider = store.providers(serverId()).find((p) => p.id === current?.providerId);
    if (provider?.promptSuggestionsEnabled === false) return null;
    return suggestion;
  });

  effect(() => {
    if (!field.focused() || field.view()?.suggestions || !promptSuggestion()) return;
    return keymap.bind(
      "tab",
      () => {
        const suggestion = promptSuggestion();
        if (suggestion) port()?.setText(suggestion);
      },
      { when: "always", overFocused: true },
    );
  });

  // Hydrate draft when Rewind populates `draftSeed`.
  effect(() => {
    const seed = own.draftSeed?.();
    const current = port();
    if (seed == null || !current) return;
    untracked(() => {
      current.setText(seed);
      own.clearDraftSeed?.();
    });
  });

  // --- attachments ---------------------------------------------------------

  // Pickers, the panels and drops put attachments into the store; the core takes them from there.
  let taking: Promise<unknown> = Promise.resolve();
  const take = async (target: ComposerPort, attachment: ComposerAttachment) => {
    try {
      const input = await interaction?.attachment(attachment, composerAttachmentFile(attachment.id));
      if (!input) return;
      if (attachment.kind === "review") {
        for (const old of target.view().attachments) if (old.kind === "review") target.detach(old.id);
      }
      rememberSource(target.attach(input), attachment);
      forgetAttachmentFile(attachment.id);
    } catch (cause) {
      fail("Could not attach", cause);
    } finally {
      preparing.update((n) => n - 1);
    }
  };
  effect(() => {
    const target = port();
    if (!target) return;
    const id = composerKey();
    const host = serverId() || undefined;
    const incoming = store.composerAttachments(id, host);
    if (incoming.length === 0) return;
    untracked(() =>
      batch(() => {
        store.clearComposerAttachments(id, host);
        preparing.update((n) => n + incoming.length);
        // In the order they came, however long each takes to read.
        for (const attachment of incoming) taking = taking.then(() => take(target, attachment));
      }),
    );
  });

  // Read while the composer that received them is still the one to attach to; sending waits.
  const attachLocal = async (urls: readonly string[], types?: readonly string[]) => {
    const key = composerKey();
    const host = serverId() || undefined;
    preparing.update((n) => n + 1);
    const { files, failed } = await readLocalFiles(urls, types);
    for (const file of files) store.addComposerAttachment(key, fileAttachment(file), host);
    preparing.update((n) => n - 1);
    if (failed.length) fail("Could not attach", failed.join(", "));
  };

  const removeAttachment = (id: string) => {
    const source = attachmentSource(id);
    port()?.detach(id);
    if (source) releaseAttachment(source);
  };

  // --- send ----------------------------------------------------------------

  const send = (behavior: SendBehavior) => {
    if (preparing() > 0 || providersPending() || own.submitting === true) return;
    if (own.onCustomSubmit) {
      const current = port();
      const draftId = own.draftId;
      const host = serverId() || undefined;
      const portAttachments = (current?.view().attachments ?? [])
        .map((one) => attachmentSource(one.id))
        .filter((one): one is ComposerAttachment => one != null);
      const pendingStoreAttachments = store.composerAttachments(composerKey(), host);
      const attachments = portAttachments.length > 0 ? portAttachments : pendingStoreAttachments;
      const attachmentFiles = collectAttachmentFiles(attachments);
      const text = field.text();
      if (!own.allowEmptySubmit && !text.trim() && attachments.length === 0) return;
      hideComposerFailure(composerKey());
      fullscreen.set(false);
      const clear = () => {
        if (current) {
          for (const one of current.view().attachments) current.detach(one.id);
          current.setText("");
        } else {
          field.type("");
        }
        if (draftId) store.clearDraftConfig(draftId);
        store.clearComposerAttachments(composerKey(), host);
      };
      void Promise.resolve(
        own.onCustomSubmit({
          text,
          attachments,
          attachmentFiles,
          providerId: draftProvider(),
          draftConfig: draftId
            ? { ...store.draftConfig(draftId), modeId: draftMode(store.draftConfig(draftId).modeId) }
            : {},
          clear,
        }),
      ).catch((cause: unknown) => {
        fail("Not sent", cause);
      });
      return;
    }
    const current = port();
    if (!current) return;
    const host = serverId() || undefined;
    const workspaceKey = workspaceId();
    const hasReview = current.view().attachments.some((one) => one.kind === "review");
    const sent = () => {
      if (hasReview) store.clearReviewCommentDrafts(workspaceKey, host);
    };
    const key = composerKey();
    const scope = currentScope();
    hideComposerFailure(key);
    fullscreen.set(false);
    // If the send rejects without transitioning `sendError` through `""` (e.g. retrying with the
    // same error or a synchronous pre-send rejection), show the failure card once here.
    const failed = (cause: unknown) => {
      const fromView = untracked(sendError);
      const message =
        fromView || `Not sent: ${(cause instanceof Error ? cause.message : String(cause)).replace(/^Error:\s*/u, "")}`;
      if (isNewSendFailure(key, message)) {
        showComposerFailureLine(key, message, scope);
      }
    };
    const draftId = own.draftId;
    if (!isDraft() || !draftId) {
      void current.submit(behavior).then(sent, failed);
      return own.onSent?.();
    }

    const chosen = store.draftConfig(draftId);
    const provider = draftProvider();
    if (!provider) return fail("No agent provider on this Host");
    const created = own.onAgentCreated;
    const draftModelPreset =
      chosen.modelPreset && chosen.modelPreset.providerId === provider
        ? {
            name: chosen.modelPreset.name,
            source: chosen.modelPreset.source,
            baseFeatureValues: chosen.modelPreset.baseFeatureValues,
            baseThinkingOptionId: chosen.modelPreset.baseThinkingOptionId ?? null,
          }
        : undefined;
    void interaction
      ?.createFromDraft(serverId(), draftId, workspaceKey, {
        provider,
        cwd: own.cwd ?? workspace()?.path ?? "",
        model: chosen.modelId,
        modeId: draftMode(chosen.modeId),
        thinkingOptionId: chosen.thinkingOptionId,
        featureValues: chosen.speedOptionId
          ? { ...chosen.featureValues, fast_mode: chosen.speedOptionId === "fast" }
          : chosen.featureValues,
        ...(draftModelPreset ? { modelPreset: draftModelPreset } : {}),
      })
      .then((agentId) => {
        store.clearDraftConfig(draftId);
        sent();
        created?.(agentId);
      }, failed);
  };

  /** `/exit`, `/clear` and `/btw`, which the core leaves to the app. */
  const runCommand = async (name: string, args: string) => {
    const id = own.agentId;
    const current = port();
    if (!id) return;
    const host = serverId() || undefined;
    const workspaceKey = workspaceId();
    hideComposerFailure(composerKey());
    try {
      if (name === "btw") {
        if ((current?.view().attachments.length ?? 0) > 0) {
          current?.setText(args ? `/btw ${args}` : "/btw");
          return fail("Side questions support text only", "Remove the attachments to send this question.");
        }
        if (args) await clientForHost().startBtw(id, args);
        return own.openBtw?.();
      }
      if (name === "exit" && own.onExit) return own.onExit();
      await clientForHost().archiveAgent(id);
      const panel = store
        .openPanels(workspaceKey, host)
        .find((p) => p.target.kind === "agent" && p.target.agentId === id);
      if (!panel) return;
      if (name === "exit") store.closeWorkspacePanel(workspaceKey, panel.panelId, host);
      else {
        store.replaceWorkspacePanel(workspaceKey, panel.panelId, { kind: "draft", draftId: `${Date.now()}` }, host);
      }
    } catch (cause) {
      // The command stays in the field to try again.
      current?.setText(args ? `/${name} ${args}` : `/${name}`);
      fail(`/${name} failed`, name === "btw" ? sideQuestionFailure(cause) : cause);
    }
  };

  function run(action: ComposerAction) {
    switch (action.type) {
      case "submit":
        return send(action.behavior);
      case "steerQueued":
        if (own.agentId && interaction) {
          void interaction
            .session(own.agentId)
            .steerQueued()
            .catch((cause: unknown) => fail("Not sent now", cause));
        }
        return;
      case "clientCommand":
        return void runCommand(action.name, action.arguments);
      case "resolveCommand": {
        const current = port();
        if (current?.resolveCommand) {
          void current.resolveCommand(action.behavior).then((next) => run(next));
        }
        return;
      }
    }
  }

  /** The send button: Enter, past an open list. */
  const pressSend = (alternate = false) => {
    field.commit();
    if (field.view()?.suggestions) port()?.dismissSuggestions();
    if (own.onCustomSubmit && (!port() || own.allowEmptySubmit)) {
      send("queue");
      return;
    }
    field.press("enter", alternate);
  };

  const appendToDraft = (words: string, id = composerKey()) => {
    const target = id === composerKey() ? port() : interaction?.composer(id);
    if (!target) return;
    const now = target.view().text;
    target.setText(now.trim() ? `${now.replace(/\s+$/, "")} ${words}` : words);
    if (id === composerKey()) field.focus();
  };

  const cancelTurn = async () => {
    const id = own.agentId;
    if (!id) return;
    try {
      await clientForHost().cancelAgent(id, { keepQueue: true });
    } catch (cause) {
      fail("Could not stop", cause);
    }
  };

  const empty = () => {
    const view = field.view();
    return !view?.text.trim() && !view?.attachments.length && preparing() === 0;
  };
  const offerVoice = () =>
    empty() &&
    !readOnly() &&
    !!own.agentId &&
    !!voicePort() &&
    !!features()?.realtimeVoice &&
    !store.realtimeVoiceState().active;

  // --- voice ---------------------------------------------------------------

  const voiceAction = async (action: () => void | Promise<void>) => {
    try {
      await action();
    } catch (cause) {
      fail("Voice failed", cause);
    }
  };

  const startDictation = () => {
    const key = composerKey();
    setDictationOwner(key);
    void voiceAction(() => voicePort()?.startDictation(key, serverId() || undefined));
  };

  const finishDictation = async (send: boolean, retry = false) => {
    const voice = voicePort();
    if (!voice || finishingDictation()) return;
    const key = dictationOwner() ?? composerKey();
    finishingDictation.set(true);
    await voiceAction(async () => {
      const answer = retry ? voice.retryDictation?.() : voice.finishDictation();
      const transcript = ((await answer) ?? "").trim();
      if (transcript) appendToDraft(transcript, key);
      setDictationOwner(null);
      if (send && key === composerKey()) pressSend();
    });
    finishingDictation.set(false);
  };

  const startRealtime = () => {
    const id = own.agentId;
    if (!id) return;
    setRealtimeOwner(id);
    void voiceAction(() => voicePort()?.startRealtime(id));
  };

  const stopRealtime = () => {
    const agentId = realtimeOwner() ?? own.agentId;
    if (!agentId) return;
    void voiceAction(async () => {
      await voicePort()?.stopRealtime();
      setRealtimeOwner(null);
      const srvId = serverId() || undefined;
      if (isAgentBusy(store.agentById(agentId, srvId)?.status)) {
        await clientForHost(srvId).cancelAgent(agentId, { keepQueue: true });
      }
    });
  };

  // --- view ----------------------------------------------------------------

  return (
    <View
      {...rest}
      class={`w-full gap-2 ${own.class ?? ""}`}
      style={[isMobileLayout() ? { pointerEvents: "box-none" } : null, rest.style ?? null]}
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0) composerWidth.set(w);
      }}
      onFileDrop={(event) => {
        if (readOnly()) return;
        // Desktops give the files' URLs, the web their contents.
        if (event.files.length === 0) return void attachLocal(event.uris, event.mimeTypes);
        const key = composerKey();
        const host = serverId() || undefined;
        const oversized: string[] = [];
        for (const dropped of event.files) {
          if (dropped.file && dropped.size <= ATTACHMENT_MAX_BYTES) {
            store.addComposerAttachment(key, fileAttachment(dropped.file), host);
          } else {
            oversized.push(dropped.name);
          }
        }
        if (oversized.length) fail("Over 256 MiB, not attached", oversized.join(", "));
      }}
    >
      <CapsuleDock agentId={own.agentId ?? ""} todos={latestTodos()} />
      {/* What the conversation fades out under: the box and the lines of text right above it. */}
      <View
        class="gap-2"
        style={isMobileLayout() ? { pointerEvents: "box-none" } : undefined}
        onLayout={(event) => own.onBoxHeight?.(Math.round(event.bounds.size.height))}
      >
      <If when={voicePort()}>
        <RealtimeVoiceBar
          onToggleMute={(muted) => void voiceAction(() => voicePort()?.setRealtimeMuted(muted))}
          onStop={stopRealtime}
        />
      </If>
      <If when={hint()}>
        <Text class="px-4 text-xs text-muted-foreground">{hint()}</Text>
      </If>
      <If when={isDraft() && sending()}>
        <Text class="px-4 text-xs text-muted-foreground">Starting agent…</Text>
      </If>

      <FloatingChrome
        chromeRole="composer"
        class={isMobileLayout() ? "gap-1.5 rounded-3xl p-1.5" : "gap-1.5 p-2"}
        style={isMobileLayout() ? undefined : { borderRadius: DESKTOP_TOKENS.composerRadius }}
      >
        <If
          when={dictating()}
          else={
            <View class="gap-1">
              <If when={field.view()?.suggestions}>
                {(list) => <Suggestions list={list()} field={field} />}
              </If>
              <AttachmentsTray
                items={field.view()?.attachments ?? []}
                onRemove={removeAttachment}
                onRetry={(id) => port()?.retryAttachment(id)}
              />
              <MessageInput
                ref={field.ref}
                value={field.text()}
                multiline
                readonly={readOnly()}
                placeholder={readOnly() ? "Read-only" : (own.placeholder ?? "Ask anything, @ to mention…")}
                accessibilityLabel="Message"
                submitBehavior={platform.desktop ? "submit" : "newline"}
                pasteMaxSize={ATTACHMENT_MAX_BYTES}
                class={
                  isMobileLayout()
                    ? "max-h-48 bg-transparent px-4 pt-3.5 pb-2 text-[15px] text-foreground"
                    : "max-h-48 bg-transparent px-2.5 py-2 text-[15px] leading-[21px] text-foreground"
                }
                style={{
                  minHeight: designTokens().composerMinInputHeight,
                  placeholderColor: token("ait-placeholder"),
                }}
                onChange={({ value }) => {
                  hideComposerFailure(composerKey());
                  field.type(value);
                }}
                onSelectionChange={field.select}
                onCompositionChange={(event) => field.compose(event.composing)}
                onSubmit={() => {
                  if (own.onCustomSubmit && (!port() || (own.allowEmptySubmit && !field.view()?.suggestions))) {
                    send("queue");
                  } else {
                    field.press("enter");
                  }
                }}
                onFocus={() => field.focused.set(true)}
                onBlur={() => field.focused.set(false)}
                onPaste={(event) => {
                  for (const file of event.files) {
                    store.addComposerAttachment(composerKey(), fileAttachment(file), serverId() || undefined);
                  }
                  // Files copied in a file manager come as URLs only.
                  if (event.files.length === 0 && event.uris.length > 0) void attachLocal(event.uris);
                  if (event.tooLarge.length) fail("Pasted file is over 256 MiB");
                }}
              />
              <If when={promptSuggestion()}>
                {(suggestion) => (
                  <View
                    role="button"
                    accessibilityLabel={`Accept suggestion: ${suggestion()}`}
                    onPress={() => port()?.setText(suggestion())}
                    class={
                      isMobileLayout()
                        ? "min-h-[36px] flex-row items-center justify-between gap-2 px-4 py-1.5 active:opacity-75"
                        : "flex-row items-center justify-between gap-2 px-2.5 pb-1"
                    }
                  >
                    <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {suggestion()}
                    </Text>
                    <If when={!isMobileLayout()}>
                      <Text class="shrink-0 text-[11px] font-mono text-muted-foreground">Tab</Text>
                    </If>
                  </View>
                )}
              </If>
              <View
                class={
                  isMobileLayout()
                    ? "flex-row items-center justify-between gap-2 overflow-hidden px-2.5 pt-0.5 pb-2"
                    : "flex-row items-center justify-between gap-1.5 overflow-hidden px-1.5 pt-0.5 pb-0.5"
                }
              >
                <View
                  class={
                    isMobileLayout()
                      ? "-ml-[7px] min-w-0 shrink flex-row items-center gap-2"
                      : "min-w-0 shrink flex-row items-center gap-1"
                  }
                >
                  <If when={!own.hideAgentControls}>
                    <AttachmentMenu
                      agentId={composerKey()}
                      workspaceId={workspaceId()}
                      serverId={serverId() || undefined}
                      onTakePhoto={own.onTakePhoto}
                      onPickBrowserElement={platform.desktop ? own.onPickBrowserElement : undefined}
                      onExpandEditor={readOnly() ? undefined : () => fullscreen.set(true)}
                      onError={failLine}
                    />
                    <If
                      when={isMobileLayout()}
                      else={
                        <If when={toolbar().showSeparateMode}>
                          <AgentControls
                            section="mode"
                            compactModeLabel={!toolbar().showModeLabel}
                            hideModeChevron={!toolbar().showModeChevron}
                            agentId={own.agentId}
                            draftId={own.draftId}
                            serverId={serverId() || undefined}
                            workspaceId={workspaceId()}
                            onFastModeChange={own.onFastModeChange}
                            onError={failLine}
                          />
                        </If>
                      }
                    >
                      <AgentControls
                        section="all"
                        agentId={own.agentId}
                        draftId={own.draftId}
                        serverId={serverId() || undefined}
                        workspaceId={workspaceId()}
                        onFastModeChange={own.onFastModeChange}
                        onError={failLine}
                      />
                    </If>
                  </If>
                </View>
                <View
                  class={
                    isMobileLayout()
                      ? "shrink-0 flex-row items-center gap-2 pr-1.5"
                      : "min-w-0 shrink flex-row items-center gap-1 pr-0.5"
                  }
                >
                  <If when={!own.hideAgentControls && !isMobileLayout()}>
                    <AgentControls
                      section="model"
                      iconOnlyModel={!toolbar().showModelLabel}
                      hideThinkingLabel={!toolbar().showThinkingLabel}
                      hideModelChevron={!toolbar().showModelChevron}
                      includeModeInPopover={!toolbar().showSeparateMode}
                      agentId={own.agentId}
                      draftId={own.draftId}
                      serverId={serverId() || undefined}
                      workspaceId={workspaceId()}
                      onFastModeChange={own.onFastModeChange}
                      onError={failLine}
                    />
                  </If>
                  <If when={!own.hideAgentControls && own.agentId && (isMobileLayout() || toolbar().showContextRing)}>
                    <ContextWindowMeter
                      serverId={serverId()}
                      agentId={own.agentId!}
                      usage={agent()?.contextUsage ?? null}
                    />
                  </If>
                  <If when={!own.hideAgentControls && voicePort() && features()?.dictation && (isMobileLayout() || toolbar().showDictate)}>
                    <IconButton
                      size="md"
                      round
                      icon={MicIcon}
                      accessibilityLabel="Dictate"
                      tooltip={tooltipBubble("Dictate")}
                      disabled={readOnly() || store.realtimeVoiceState().active}
                      onPress={startDictation}
                    />
                  </If>
                  {/* While running with an empty draft (and no voice CTA), Stop replaces Send in place. */}
                  <If when={running() && !readOnly() && !!own.agentId}>
                    <RoundButton
                      diameter={isMobileLayout() ? undefined : 28}
                      variant="secondary"
                      icon={StopIcon}
                      accessibilityLabel="Stop turn"
                      tooltip={isMobileLayout() ? undefined : tooltipBubble("Stop")}
                      onPress={() => void cancelTurn()}
                    />
                  </If>
                  {/* One primary button: voice while the draft is empty, send once there is something (or idle). */}
                  <If when={!(running() && !readOnly() && !!own.agentId && empty() && !offerVoice())}>
                    <If
                      when={offerVoice()}
                      else={
                        <RoundButton
                          diameter={isMobileLayout() ? undefined : 28}
                          variant={canSend() ? "default" : "secondary"}
                          icon={ArrowUpIcon}
                          accessibilityLabel={sendLabel()}
                          tooltip={isMobileLayout() ? undefined : tooltipBubble(sendLabel())}
                          disabled={!canSend()}
                          onPress={() => pressSend()}
                        />
                      }
                    >
                      <RoundButton
                        diameter={isMobileLayout() ? undefined : 28}
                        variant="default"
                        icon={WaveIcon}
                        accessibilityLabel="Start voice conversation"
                        tooltip={isMobileLayout() ? undefined : tooltipBubble("Voice conversation")}
                        onPress={startRealtime}
                      />
                    </If>
                  </If>
                </View>
              </View>
            </View>
          }
        >
          <DictationOverlay
            busy={finishingDictation()}
            onCancel={() => void voiceAction(() => voicePort()?.cancelDictation())}
            onInsert={() => void finishDictation(false)}
            onSend={() => void finishDictation(true)}
            onRetry={
              voicePort()?.retryDictation
                ? () => void finishDictation(false, true)
                : undefined
            }
          />
        </If>
      </FloatingChrome>
      </View>

      <Dialog open={fullscreen()} onOpenChange={(next) => fullscreen.set(next)}>
        <DialogContent width={760} scroll={false} autoFocus>
          <DialogTitle>Edit message</DialogTitle>
          <Input
            multiline
            accessibilityLabel="Message"
            class="h-96"
            value={field.text()}
            onValueChange={field.type}
          />
          <View class="flex-row justify-end gap-2">
            <Button variant="ghost" onPress={() => fullscreen.set(false)}>Done</Button>
            <Button disabled={!canSend()} onPress={() => pressSend()}>
              {sendLabel()}
            </Button>
          </View>
        </DialogContent>
      </Dialog>
    </View>
  );
}

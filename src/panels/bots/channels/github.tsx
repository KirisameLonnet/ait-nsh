// A GitHub review channel: App credentials, repository bindings and the webhook it issues.

import { Picker, signal, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button } from "@/ui";

import { Buttons, Choice, ErrorText, Hint, Segments, TextField, Toggle } from "../common";
import { copy, fill } from "../copy";
import { action } from "../query";
import type { BotScope } from "../scope";
import type { BotChannel } from "../types";
import {
  buildGithubAppSetup,
  buildGithubChannelConfig,
  createGithubChannelDraft,
  GITHUB_PRIVATE_KEY_BYTES,
  restorePem,
  type GithubChannelDraft,
  type GithubDraftError,
  type GithubRepositoryDraft,
  validGithubPrivateKey,
} from "./github-model";
import { CopyRow, webhookFailure } from "./webhook";

const VALIDATION: Record<GithubDraftError, string> = copy.githubChannel.validation;
const SETUP_ERRORS: Record<string, string> = copy.githubChannel.setupErrors;

function RepositoryEditor(props: {
  repository: GithubRepositoryDraft;
  projects: readonly { id: string; label: string }[];
  disabled: boolean;
  removable: boolean;
  onChange: (repository: GithubRepositoryDraft) => void;
  onRemove: () => void;
}) {
  return (
    <View class="gap-2">
      <Hint text={copy.githubChannel.repositoryBinding} />
      <TextField
        label={copy.githubChannel.repository}
        placeholder="owner/repository"
        value={props.repository.fullName}
        disabled={props.disabled}
        onChange={(fullName) => props.onChange({ ...props.repository, fullName })}
      />
      <Choice
        label={copy.githubChannel.project}
        placeholder={props.projects.length ? copy.githubChannel.selectProject : copy.githubChannel.noProjects}
        value={props.repository.projectId}
        options={props.projects}
        disabled={props.disabled}
        onChange={(projectId) => props.onChange({ ...props.repository, projectId })}
      />
      <TextField
        label={copy.githubChannel.allowedSenders}
        hint={copy.githubChannel.allowedSendersHint}
        placeholder="maintainer, release-manager"
        value={props.repository.allowedSenders}
        disabled={props.disabled}
        onChange={(allowedSenders) => props.onChange({ ...props.repository, allowedSenders })}
      />
      <If when={props.removable}>
        <Button size="sm" variant="ghost" disabled={props.disabled} onPress={() => props.onRemove()}>
          {copy.githubChannel.removeRepository}
        </Button>
      </If>
    </View>
  );
}

export function GithubForm(props: { scope: BotScope; channel?: BotChannel; active: boolean; onDone: () => void }) {
  const store = AitStoreContext();
  const { port, ws } = props.scope;
  const canImportKey = () => props.scope.has("workspaceBotGithubCredentialSetup");
  const discoverMention = () => props.scope.has("workspaceBotGithubSlugDiscovery") && !props.channel;
  const projects = () =>
    store.projects(props.scope.serverId).map((one) => ({ id: one.id.slice(one.id.indexOf("/") + 1), label: one.name }));
  const draft = signal<GithubChannelDraft>(
    createGithubChannelDraft({
      channelId: crypto.randomUUID(),
      channel: props.channel,
      repositoryKey: crypto.randomUUID(),
      defaultProjectId: projects()[0]?.id,
    }),
  );
  const keyMode = signal<"upload" | "paste">("upload");
  const uploaded = signal<{ name: string; pem: string } | null>(null);
  const pasted = signal("");
  const invalid = signal<string | undefined>(undefined);
  const issued = signal<{ url: string; secret: string; mention?: string } | null>(null);
  const save = action();
  const disabled = () => save.pending() || !props.active;
  const change = (patch: Partial<GithubChannelDraft>) => {
    invalid.set(undefined);
    save.reset();
    draft.set({ ...draft(), ...patch });
  };
  const upload = async () => {
    invalid.set(undefined);
    try {
      const [file] = await Picker.pickFiles({ maxSize: GITHUB_PRIVATE_KEY_BYTES });
      if (!file) return;
      if (!/\.pem$/i.test(file.name) || file.file === null) throw new Error("invalidPrivateKey");
      const pem = await file.file.text();
      if (!validGithubPrivateKey(pem)) throw new Error("invalidPrivateKey");
      uploaded.set({ name: file.name, pem });
    } catch {
      invalid.set(VALIDATION.privateKey);
    }
  };
  const submit = () =>
    save.run(async () => {
      const result = canImportKey()
        ? buildGithubAppSetup(
            draft(),
            keyMode() === "upload" ? (uploaded()?.pem ?? "") : restorePem(pasted()),
            Boolean(props.channel),
            discoverMention(),
          )
        : buildGithubChannelConfig(draft());
      invalid.set(result.error ? VALIDATION[result.error] : undefined);
      if (result.error !== null) return;
      const config = result.config;
      const channelId = draft().channelId;
      const enabled = draft().enabled;
      if ("clientId" in config) {
        const answer = await port.githubConfigure(ws, {
          channelId,
          editing: Boolean(props.channel),
          enabled,
          ...config,
        });
        uploaded.set(null);
        pasted.set("");
        if (answer.state === "updated") return props.onDone();
        if (answer.state === "created" && answer.url && answer.secret) {
          const made = answer.channel?.config;
          issued.set({
            url: answer.url,
            secret: answer.secret,
            mention: made?.kind === "github" ? made.mention : config.mention,
          });
          return;
        }
        throw new Error(SETUP_ERRORS[answer.reason ?? ""] ?? copy.disconnected);
      }
      if (props.channel) {
        await port.updateChannel(ws, props.channel.id, { config, enabled });
        return props.onDone();
      }
      const made = await port.githubCreate(ws, channelId, config, enabled);
      if (made.state !== "created" || !made.url || !made.secret) throw new Error(webhookFailure(made.reason));
      issued.set({ url: made.url, secret: made.secret, mention: config.mention });
    });
  const updateRepository = (key: string, repository: GithubRepositoryDraft) =>
    change({ repositories: draft().repositories.map((one) => (one.key === key ? repository : one)) });
  return (
    <View class="gap-3 rounded-(--radius) bg-card p-4">
      <If when={issued()}>
        <CopyRow label={copy.githubChannel.webhookUrl} value={issued()?.url ?? ""} />
        <CopyRow label={copy.githubChannel.webhookSecretRef} value={issued()?.secret ?? ""} />
        <Hint text={copy.githubChannel.webhookCopyHint} />
        <Hint
          text={issued()?.mention ? fill(copy.githubChannel.triggerMention, { mention: issued()!.mention! }) : undefined}
        />
        <Button size="sm" onPress={() => props.onDone()}>
          {copy.close}
        </Button>
      </If>
      <If when={!issued()}>
        <Hint text={props.channel ? copy.githubChannel.edit : copy.githubChannel.add} />
        <TextField
          label={canImportKey() ? copy.githubChannel.clientId : copy.githubChannel.appId}
          hint={canImportKey() ? copy.githubChannel.clientIdHint : undefined}
          value={draft().appId}
          disabled={disabled()}
          onChange={(appId) => change({ appId })}
        />
        <If when={!canImportKey()}>
          <TextField
            label={copy.githubChannel.installationId}
            value={draft().installationId}
            disabled={disabled()}
            onChange={(installationId) => change({ installationId })}
          />
        </If>
        <If when={!discoverMention()}>
          <TextField
            label={copy.githubChannel.mention}
            hint={copy.githubChannel.mentionHint}
            placeholder="ait-review"
            value={draft().mention}
            disabled={disabled()}
            onChange={(mention) => change({ mention })}
          />
        </If>
        <Choice
          label={copy.githubChannel.statusLanguage}
          value={draft().statusLanguage}
          options={(["en", "zh-cn"] as const).map((id) => ({ id, label: copy.githubChannel.statusLanguageNames[id] }))}
          disabled={disabled()}
          onChange={(statusLanguage) => change({ statusLanguage: statusLanguage as "en" | "zh-cn" })}
        />
        <Hint text={copy.githubChannel.statusLanguageHint} />
        <If when={canImportKey()}>
          <Hint text={copy.githubChannel.privateKey} />
          <Hint text={props.channel ? copy.githubChannel.keepPrivateKeyHint : copy.githubChannel.importPrivateKeyHint} />
          <Segments
            options={[
              { id: "upload", label: copy.githubChannel.uploadPrivateKey },
              { id: "paste", label: copy.githubChannel.pastePrivateKey },
            ]}
            value={keyMode()}
            disabled={disabled()}
            onChange={(mode) => {
              keyMode.set(mode as "upload" | "paste");
              if (mode === "upload") void upload();
            }}
          />
          {/* The key is masked: it is never drawn back. */}
          <If when={keyMode() === "paste"}>
            <TextField
              label={copy.githubChannel.pastePrivateKey}
              secret
              placeholder="-----BEGIN RSA PRIVATE KEY-----"
              value={pasted()}
              disabled={disabled()}
              onChange={(pem) => pasted.set(pem)}
            />
          </If>
          <If when={keyMode() === "upload" && uploaded()}>
            <Hint text={uploaded()?.name} />
            <Button size="sm" variant="ghost" disabled={disabled()} onPress={() => uploaded.set(null)}>
              {copy.githubChannel.clearPrivateKey}
            </Button>
          </If>
        </If>
        <If when={!canImportKey()}>
          <TextField
            label={copy.githubChannel.privateKeyRef}
            hint={copy.githubChannel.privateKeyHint}
            value={draft().privateKeyRef}
            disabled={disabled()}
            onChange={(privateKeyRef) => change({ privateKeyRef })}
          />
        </If>
        <Hint text={props.channel ? copy.githubChannel.webhookIssuedHint : copy.githubChannel.webhookHint} />
        <Each of={draft().repositories} key={(one) => one.key}>
          {(one) => (
            <RepositoryEditor
              repository={one()}
              projects={projects()}
              disabled={disabled()}
              removable={draft().repositories.length > 1}
              onChange={(next) => updateRepository(one().key, next)}
              onRemove={() => change({ repositories: draft().repositories.filter((item) => item.key !== one().key) })}
            />
          )}
        </Each>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled() || draft().repositories.length >= 100}
          onPress={() =>
            change({
              repositories: [
                ...draft().repositories,
                { key: crypto.randomUUID(), fullName: "", projectId: projects()[0]?.id ?? "", allowedSenders: "" },
              ],
            })
          }
        >
          {copy.githubChannel.addRepository}
        </Button>
        <Toggle label={copy.channelEnabled} checked={draft().enabled} disabled={disabled()} onChange={(enabled) => change({ enabled })} />
        <ErrorText text={invalid() ?? save.error()} />
        <Buttons>
          <Button size="sm" disabled={disabled()} onPress={() => void submit()}>
            {copy.save}
          </Button>
          <Button size="sm" variant="ghost" disabled={save.pending()} onPress={() => props.onDone()}>
            Cancel
          </Button>
        </Buttons>
      </If>
    </View>
  );
}

// Webhooks the Ait Hub hosts. The secret is shown once and is kept nowhere.

import { Clipboard, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint } from "../common";
import { copy } from "../copy";
import { action } from "../query";
import type { BotScope } from "../scope";

const FAILURES: Record<string, string> = {
  centerOffline: copy.webhookCenterOffline,
  centerUnsupported: copy.webhookCenterUnsupported,
  automationUnavailable: copy.webhookAutomationUnavailable,
  limitReached: copy.webhookLimitReached,
  centerError: copy.webhookCenterError,
};
export const webhookFailure = (reason: string | undefined) => FAILURES[reason ?? ""] ?? copy.webhookCenterError;

function example(url: string, secret: string): string {
  return `curl -X POST '${url}' \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"text":"Hello"}'`;
}

export function CopyRow(props: { label: string; value: string }) {
  const copied = signal(false);
  return (
    <View class="gap-1">
      <Hint text={props.label} />
      <Text class="text-sm text-foreground">{props.value}</Text>
      <Button
        size="sm"
        variant="ghost"
        accessibilityLabel={`${copy.webhookCopy} ${props.label}`}
        onPress={() => void Clipboard.writeText(props.value).then(() => copied.set(true))}
      >
        {copied() ? copy.webhookCopied : copy.webhookCopy}
      </Button>
    </View>
  );
}

function Issued(props: { url: string; secret: string; onDone: () => void }) {
  return (
    <View class="gap-3">
      <CopyRow label={copy.webhookUrl} value={props.url} />
      <CopyRow label={copy.webhookSecret} value={props.secret} />
      <Hint text={copy.webhookSecretOnce} />
      <CopyRow label={copy.webhookExample} value={example(props.url, props.secret)} />
      <Hint text={copy.webhookExampleHint} />
      <Button size="sm" onPress={() => props.onDone()}>
        {copy.webhookDone}
      </Button>
    </View>
  );
}

export function WebhookSetup(props: { scope: BotScope; active: boolean; onDone: () => void }) {
  const issued = signal<{ url: string; secret: string } | null>(null);
  const create = action();
  const submit = () =>
    create.run(async () => {
      const answer = await props.scope.port.webhookCreate(props.scope.ws);
      const url = answer.url ?? (answer.channel?.config.kind === "webhook" ? answer.channel.config.url : undefined);
      if (answer.state !== "created" || !answer.secret || !url) throw new Error(webhookFailure(answer.reason));
      issued.set({ url, secret: answer.secret });
    });
  return (
    <If
      when={issued()}
      else={
        <View class="gap-3">
          <Hint text={copy.webhookHint} />
          <ErrorText text={create.error()} />
          <Buttons>
            <Button size="sm" disabled={!props.active || create.pending()} onPress={() => void submit()}>
              {copy.webhookCreate}
            </Button>
            <Button size="sm" variant="ghost" disabled={create.pending()} onPress={() => props.onDone()}>
              Cancel
            </Button>
          </Buttons>
        </View>
      }
    >
      {(one) => <Issued url={one().url} secret={one().secret} onDone={props.onDone} />}
    </If>
  );
}

/** An existing webhook's address, and a new secret on request. */
export function WebhookDetails(props: { scope: BotScope; channelId: string; url: string; disabled: boolean }) {
  const issued = signal<{ url: string; secret: string } | null>(null);
  const rotate = action();
  const submit = async () => {
    const yes = await props.scope.confirm({
      title: copy.webhookRotate,
      message: copy.webhookRotateConfirm,
      confirm: copy.webhookRotate,
    });
    if (!yes) return;
    await rotate.run(async () => {
      const answer = await props.scope.port.webhookRotate(props.scope.ws, props.channelId);
      if (answer.state !== "rotated" || !answer.secret) throw new Error(webhookFailure(answer.reason));
      issued.set({ url: answer.url ?? props.url, secret: answer.secret });
    });
  };
  return (
    <If
      when={issued()}
      else={
        <View class="gap-2">
          <CopyRow label={copy.webhookUrl} value={props.url} />
          <ErrorText text={rotate.error()} />
          <Button size="sm" variant="ghost" disabled={props.disabled || rotate.pending()} onPress={() => void submit()}>
            {copy.webhookRotate}
          </Button>
        </View>
      }
    >
      {(one) => <Issued url={one().url} secret={one().secret} onDone={() => issued.set(null)} />}
    </If>
  );
}

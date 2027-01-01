// Channels set up from credentials: a pasted App Secret, or an environment variable reference.

import { signal, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint, TextField, Toggle } from "../common";
import { copy, fill } from "../copy";
import { action } from "../query";
import type { BotScope } from "../scope";

export const CREDENTIAL_REF = /^env:AIT_SERVER_CREDENTIAL_[A-Z0-9_]{1,96}$/;

export function ManualSetup(props: {
  scope: BotScope;
  kind: "telegram" | "feishu" | "lark" | "qq";
  /** One id per opened form: a retry after a lost response must not create a second channel. */
  channelId: string;
  active: boolean;
  onDone: () => void;
}) {
  const { port, ws } = props.scope;
  const tokenRef = signal("");
  const appId = signal("");
  const secret = signal("");
  const allowGroups = signal(false);
  const create = action();
  const platform = () => (props.kind === "lark" ? copy.lark : copy.feishu);
  /** A pasted secret is verified by the Host; a reference still uses the variable. */
  const appSetup = () =>
    props.kind === "qq" ||
    (props.kind === "lark" && props.scope.has("workspaceBotLarkSetup")) ||
    (props.kind === "feishu" && props.scope.has("workspaceBotFeishuSetup"));
  const pasted = () => appSetup() && !CREDENTIAL_REF.test(secret());
  const valid = () =>
    props.kind === "telegram"
      ? CREDENTIAL_REF.test(tokenRef())
      : Boolean(appId().trim()) && (CREDENTIAL_REF.test(secret()) || (pasted() && Boolean(secret().trim())));
  const submit = () =>
    create.run(async () => {
      const kind = props.kind;
      if (kind === "qq" || (kind !== "telegram" && pasted())) {
        await port.connectApp(ws, kind, {
          channelId: props.channelId,
          appId: appId().trim(),
          appSecret: secret().trim(),
          allowGroups: allowGroups(),
        });
      } else {
        await port.createChannel(
          ws,
          props.channelId,
          kind === "telegram"
            ? { kind, tokenRef: tokenRef(), allowedSenders: [], allowGroups: allowGroups() }
            : { kind, appId: appId().trim(), secretRef: secret(), allowedSenders: [], allowGroups: allowGroups() },
          false,
        );
      }
      secret.set("");
      props.onDone();
    });
  const steps = () =>
    props.kind === "qq"
      ? [copy.qqManualStep1, copy.qqManualStep2]
      : props.kind !== "telegram" && appSetup()
        ? [
            copy.feishuManualStep1,
            copy.feishuManualStep2,
            copy.feishuManualStep3,
            copy.feishuManualStep4,
            copy.feishuManualStep5,
          ].map((step) =>
            fill(step, {
              platform: platform(),
              developerUrl: props.kind === "lark" ? "open.larksuite.com/app" : "open.feishu.cn/app",
            }),
          )
        : [];
  const showHint = () =>
    !pasted() && (props.kind === "telegram" ? tokenRef() : secret()) !== "" && !valid();
  return (
    <View class="gap-3">
      <Each of={steps()} key={(step) => step}>
        {(step) => <Hint text={step()} />}
      </Each>
      <If when={props.kind === "telegram"}>
        <TextField
          label={copy.tokenRef}
          hint={copy.channelRefHint}
          value={tokenRef()}
          disabled={create.pending()}
          onChange={(value) => tokenRef.set(value)}
        />
      </If>
      <If when={props.kind !== "telegram"}>
        <TextField label={copy.appId} value={appId()} disabled={create.pending()} onChange={(value) => appId.set(value)} />
        <TextField
          label={appSetup() ? copy.feishuAppSecret : copy.secretRef}
          hint={
            props.kind === "qq"
              ? copy.qqAppSecretHint
              : appSetup()
                ? fill(copy.feishuAppSecretHint, { platform: platform() })
                : copy.channelRefHint
          }
          secret={appSetup()}
          value={secret()}
          disabled={create.pending()}
          onChange={(value) => secret.set(value)}
        />
      </If>
      <ErrorText text={showHint() ? copy.channelRefHint : undefined} />
      <If when={!(props.scope.has("workspaceBotChatReception") && (props.kind === "feishu" || props.kind === "lark"))}>
        <Toggle
          label={copy.allowGroups}
          checked={allowGroups()}
          disabled={create.pending()}
          onChange={(on) => allowGroups.set(on)}
        />
      </If>
      <ErrorText text={create.error()} />
      <Buttons>
        <Button size="sm" disabled={!valid() || !props.active || create.pending()} onPress={() => void submit()}>
          {copy.addChannel}
        </Button>
        <Button size="sm" variant="ghost" disabled={create.pending()} onPress={() => props.onDone()}>
          Cancel
        </Button>
      </Buttons>
    </View>
  );
}

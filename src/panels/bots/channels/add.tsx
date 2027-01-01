// Adding a channel: the kinds the Host offers, each with its guided setup and manual fallback.

import { signal, View } from "nsh";

import { Button } from "@/ui";

import { Choice } from "../common";
import { copy } from "../copy";
import type { BotScope } from "../scope";
import { GithubForm } from "./github";
import { ImessageSetup } from "./imessage";
import { ManualSetup } from "./manual";
import { ScanSetup } from "./scan";
import { TelegramSetup } from "./telegram";
import { WebhookSetup } from "./webhook";

export type ExternalKind =
  | "telegram"
  | "feishu"
  | "lark"
  | "weixin"
  | "qq"
  | "photon_imessage"
  | "webhook"
  | "github";

export const KIND_LABELS: Record<ExternalKind, string> = {
  telegram: copy.telegram,
  feishu: copy.feishu,
  lark: copy.lark,
  weixin: copy.weixin,
  qq: copy.qq,
  photon_imessage: copy.imessage,
  webhook: copy.webhook,
  github: copy.githubChannel.github,
};

/** `types` names the daemon's base kinds; later ones it advertises by feature. */
export function channelKinds(types: readonly string[], has: (feature: string) => boolean): ExternalKind[] {
  const extra: [ExternalKind, string][] = [
    ["lark", "workspaceBotLarkSetup"],
    ["weixin", "workspaceBotWeixinSetup"],
    ["qq", "workspaceBotQqSetup"],
    ["photon_imessage", "workspaceBotImessageSetup"],
    ["webhook", "workspaceBotWebhookSetup"],
    ["github", "workspaceBotGithubSetup"],
  ];
  return [
    ...types.filter((kind): kind is "telegram" | "feishu" => kind === "telegram" || kind === "feishu"),
    ...extra.filter(([, feature]) => has(feature)).map(([kind]) => kind),
  ];
}

export function AddChannel(props: {
  scope: BotScope;
  kinds: readonly ExternalKind[];
  active: boolean;
  onDone: () => void;
}) {
  const channelId = crypto.randomUUID();
  const has = (feature: string) => props.scope.has(feature);
  const kind = signal<ExternalKind>(
    has("workspaceBotFeishuSetup") && props.kinds.includes("feishu") ? "feishu" : (props.kinds[0] ?? "telegram"),
  );
  /** The guided setup was left for the credential form. */
  const manual = signal(false);
  const guided = () => {
    if (manual()) return undefined;
    const one = kind();
    if (one === "weixin" || one === "qq") return one;
    if (one === "feishu" && has("workspaceBotFeishuSetup")) return one;
    if (one === "telegram" && has("workspaceBotTelegramSetup")) return one;
    if (one === "photon_imessage" || one === "webhook" || one === "github") return one;
    return undefined;
  };
  return (
    <View class="gap-3 rounded-(--radius) bg-card p-4">
      <Choice
        label={copy.channelType}
        value={kind()}
        options={props.kinds.map((id) => ({ id, label: KIND_LABELS[id] }))}
        onChange={(next) => {
          manual.set(false);
          kind.set(next as ExternalKind);
        }}
      />
      <Each of={[`${kind()}:${manual()}`]} key={(one) => one}>
        {() => {
          const how = guided();
          if (how === "weixin" || how === "qq" || how === "feishu") {
            return (
              <ScanSetup
                scope={props.scope}
                kind={how}
                active={props.active}
                onDone={props.onDone}
                onEnterManually={how === "weixin" ? undefined : () => manual.set(true)}
              />
            );
          }
          if (how === "telegram") {
            return (
              <TelegramSetup
                scope={props.scope}
                active={props.active}
                onDone={props.onDone}
                onUseEnvironment={() => manual.set(true)}
              />
            );
          }
          if (how === "photon_imessage") {
            return <ImessageSetup scope={props.scope} active={props.active} onDone={props.onDone} />;
          }
          if (how === "webhook") return <WebhookSetup scope={props.scope} active={props.active} onDone={props.onDone} />;
          if (how === "github") return <GithubForm scope={props.scope} active={props.active} onDone={props.onDone} />;
          const manualKind = kind() as "telegram" | "feishu" | "lark" | "qq";
          return (
            <View class="gap-3">
              <If when={manual()}>
                <Button size="sm" variant="ghost" onPress={() => manual.set(false)}>
                  {manualKind === "telegram" ? copy.telegramUseGuided : copy.feishuScanInstead}
                </Button>
              </If>
              <ManualSetup
                scope={props.scope}
                kind={manualKind}
                channelId={channelId}
                active={props.active}
                onDone={props.onDone}
              />
            </View>
          );
        }}
      </Each>
    </View>
  );
}

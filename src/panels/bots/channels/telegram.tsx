// Guided Telegram setup: create a bot with BotFather, paste its token, then pair by tapping Start.

import { openUrl, signal, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint, TextField, Toggle } from "../common";
import { copy, fill } from "../copy";
import { action } from "../query";
import type { BotScope } from "../scope";
import { QrCode } from "./qr-code";
import { useLiveSetup } from "./session";

const BOT_FATHER = "https://t.me/BotFather";

const FAILURES: Record<string, string> = {
  invalidToken: copy.telegramInvalidToken,
  alreadyConnected: copy.telegramAlreadyConnected,
  webhookConflict: copy.telegramWebhookConflict,
  pollingConflict: copy.telegramPollingConflict,
  expired: copy.telegramExpired,
  unavailable: copy.telegramUnavailable,
};

export function TelegramSetup(props: {
  scope: BotScope;
  active: boolean;
  onDone: () => void;
  onUseEnvironment: () => void;
}) {
  const { port, ws } = props.scope;
  const token = signal("");
  const allowGroups = signal(false);
  const failure = signal<string | undefined>(undefined);
  const pairing = signal<{ id: string; url: string; bot: string } | null>(null);
  const start = action();
  const begin = () =>
    start.run(async () => {
      failure.set(undefined);
      const answer = await port.telegramPairStart(ws, token().trim(), allowGroups());
      if (answer.state === "waiting" && answer.pairingId && answer.url) {
        token.set("");
        pairing.set({ id: answer.pairingId, url: answer.url, bot: answer.botUsername ?? "" });
      } else {
        failure.set(FAILURES[answer.reason ?? "unavailable"]);
      }
    });
  const live = useLiveSetup({
    sessionId: () => pairing()?.id,
    status: (id) => port.pairStatus(ws, "telegram", id),
    cancel: (id) => port.pairCancel(ws, "telegram", id),
    onDone: () => props.onDone(),
  });
  const failed = () => (pairing() && live.status()?.state === "failed" ? FAILURES[live.status()?.reason ?? "unavailable"] : undefined);
  return (
    <View class="gap-3">
      <If when={!pairing() || failed()}>
        <Hint text={`1. ${copy.telegramGuideStep1}`} />
        <Hint text={`2. ${copy.telegramGuideStep2}`} />
        <Hint text={`3. ${copy.telegramGuideStep3}`} />
        <QrCode value={BOT_FATHER} label={copy.telegramBotFatherQrLabel} />
        <Button size="sm" variant="ghost" onPress={() => void openUrl(BOT_FATHER).catch(() => {})}>
          {copy.telegramBotFatherOpen}
        </Button>
        <TextField
          label={copy.telegramToken}
          hint={copy.telegramTokenHint}
          secret
          value={token()}
          disabled={start.pending()}
          onChange={(value) => token.set(value)}
        />
        <Toggle
          label={copy.allowGroups}
          checked={allowGroups()}
          disabled={start.pending()}
          onChange={(on) => allowGroups.set(on)}
        />
        <ErrorText text={failed() ?? failure() ?? start.error()} />
        <Buttons>
          <Button size="sm" disabled={!props.active || start.pending() || !token().trim()} onPress={() => void begin()}>
            {copy.telegramContinue}
          </Button>
          <Button size="sm" variant="ghost" disabled={start.pending()} onPress={() => props.onDone()}>
            Cancel
          </Button>
        </Buttons>
        <Button size="sm" variant="ghost" onPress={() => props.onUseEnvironment()}>
          {copy.telegramUseEnvironment}
        </Button>
      </If>
      <If when={pairing() && !failed()}>
        <QrCode value={pairing()?.url ?? ""} label={copy.telegramPairQrLabel} />
        <Hint text={fill(copy.telegramPairWaiting, { bot: pairing()?.bot ?? "" })} />
        <ErrorText text={live.error()} />
        <Buttons>
          <Button size="sm" variant="ghost" onPress={() => void openUrl(pairing()!.url).catch(() => {})}>
            {copy.telegramPairOpen}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              live.stop();
              pairing.set(null);
            }}
          >
            Cancel
          </Button>
        </Buttons>
      </If>
    </View>
  );
}

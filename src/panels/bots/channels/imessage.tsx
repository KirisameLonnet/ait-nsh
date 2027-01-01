// iMessage through Photon: a project and its API key, then a code sent from the owner's address.

import { openUrl, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint, TextField } from "../common";
import { copy, fill } from "../copy";
import { action } from "../query";
import type { BotScope } from "../scope";
import { QrCode } from "./qr-code";
import { useLiveSetup } from "./session";

const PHOTON_URL = "https://app.beta.photon.codes";
const FAILURES: Record<string, string> = {
  invalidKey: copy.imessageInvalidKey,
  invalidHandle: copy.imessageInvalidHandle,
  dedicatedLine: copy.imessageDedicatedLine,
  alreadyConnected: copy.imessageAlreadyConnected,
  expired: copy.imessageExpired,
  unavailable: copy.imessageUnavailable,
};

export function ImessageSetup(props: { scope: BotScope; active: boolean; onDone: () => void }) {
  const { port, ws } = props.scope;
  const projectId = signal("");
  const apiKey = signal("");
  const handle = signal("");
  const failure = signal<string | undefined>(undefined);
  const pairing = signal<{
    id: string;
    phoneNumber: string;
    code: string;
    url: string;
    minutes: number;
    handle: string;
  } | null>(null);
  const start = action();
  const begin = () =>
    start.run(async () => {
      failure.set(undefined);
      const input = { projectId: projectId().trim(), apiKey: apiKey().trim(), handle: handle().trim() };
      const answer = await port.imessagePairStart(ws, input);
      const { state, pairingId, phoneNumber, code, url, expiresInSeconds } = answer;
      if (state === "waiting" && pairingId && phoneNumber && code && url && expiresInSeconds !== undefined) {
        apiKey.set("");
        pairing.set({
          id: pairingId,
          phoneNumber,
          code,
          url,
          minutes: Math.ceil(expiresInSeconds / 60),
          handle: input.handle,
        });
      } else {
        failure.set(FAILURES[answer.reason ?? "unavailable"]);
      }
    });
  const live = useLiveSetup({
    sessionId: () => pairing()?.id,
    status: (id) => port.pairStatus(ws, "imessage", id),
    cancel: (id) => port.pairCancel(ws, "imessage", id),
    onDone: () => props.onDone(),
  });
  const failed = () => (pairing() && live.status()?.state === "failed" ? FAILURES[live.status()?.reason ?? "unavailable"] : undefined);
  const complete = () => Boolean(projectId().trim() && apiKey().trim() && handle().trim());
  return (
    <View class="gap-3">
      <If when={pairing() && !failed()}>
        <QrCode value={pairing()?.url ?? ""} label={copy.imessagePairQrLabel} />
        <Hint text={copy.imessagePairPhoneNumber} />
        <Text class="text-sm font-medium text-foreground">{pairing()?.phoneNumber ?? ""}</Text>
        <Hint text={copy.imessagePairCode} />
        <Text class="text-sm font-medium text-foreground">{pairing()?.code ?? ""}</Text>
        <Hint text={fill(copy.imessagePairWaiting, { handle: pairing()?.handle ?? "" })} />
        <Hint text={fill(copy.imessagePairExpires, { minutes: pairing()?.minutes ?? 0 })} />
        <ErrorText text={live.error()} />
        <Buttons>
          <Button size="sm" variant="ghost" onPress={() => void openUrl(pairing()!.url).catch(() => {})}>
            {copy.imessagePairOpen}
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
      <If when={!pairing() || failed()}>
        <Hint text={`1. ${copy.imessageGuideStep1}`} />
        <Hint text={`2. ${copy.imessageGuideStep2}`} />
        <Hint text={`3. ${copy.imessageGuideStep3}`} />
        <Button size="sm" variant="ghost" onPress={() => void openUrl(PHOTON_URL).catch(() => {})}>
          {copy.imessagePhotonOpen}
        </Button>
        <Hint text={copy.imessagePrivacyNotice} />
        <TextField label={copy.imessageProjectId} value={projectId()} disabled={start.pending()} onChange={(v) => projectId.set(v)} />
        <TextField
          label={copy.imessageApiKey}
          hint={copy.imessageApiKeyHint}
          secret
          value={apiKey()}
          disabled={start.pending()}
          onChange={(v) => apiKey.set(v)}
        />
        <TextField
          label={copy.imessageHandle}
          hint={copy.imessageHandleHint}
          value={handle()}
          disabled={start.pending()}
          onChange={(v) => handle.set(v)}
        />
        <ErrorText text={failed() ?? failure() ?? start.error()} />
        <Buttons>
          <Button size="sm" disabled={!props.active || start.pending() || !complete()} onPress={() => void begin()}>
            {copy.imessageContinue}
          </Button>
          <Button size="sm" variant="ghost" disabled={start.pending()} onPress={() => props.onDone()}>
            Cancel
          </Button>
        </Buttons>
      </If>
    </View>
  );
}

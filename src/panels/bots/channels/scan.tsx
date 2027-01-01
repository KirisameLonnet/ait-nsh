// Scan-to-connect setups: Feishu, WeChat and QQ.

import { openUrl, signal, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint, Toggle } from "../common";
import { copy } from "../copy";
import type { ScanKind } from "../port";
import { action } from "../query";
import type { BotScope } from "../scope";
import { QrCode } from "./qr-code";
import { useLiveSetup } from "./session";

const TEXT: Record<ScanKind, { hint: string; waiting: string; open: string; label: string; unavailable: string }> = {
  feishu: {
    hint: copy.feishuScanHint,
    waiting: copy.feishuScanWaiting,
    open: copy.feishuScanOpen,
    label: copy.feishuScanQrLabel,
    unavailable: copy.feishuScanUnavailable,
  },
  weixin: {
    hint: copy.weixinScanHint,
    waiting: copy.weixinScanWaiting,
    open: copy.weixinScanOpen,
    label: copy.weixinScanQrLabel,
    unavailable: copy.weixinScanUnavailable,
  },
  qq: {
    hint: copy.qqScanHint,
    waiting: copy.qqScanWaiting,
    open: copy.qqScanOpen,
    label: copy.qqScanQrLabel,
    unavailable: copy.qqScanUnavailable,
  },
};

export function ScanSetup(props: {
  scope: BotScope;
  kind: ScanKind;
  active: boolean;
  onDone: () => void;
  onEnterManually?: () => void;
}) {
  const { port, ws } = props.scope;
  const allowGroups = signal(false);
  const scan = signal<{ scanId: string; url: string } | null>(null);
  const start = action();
  const begin = () =>
    start.run(async () => {
      scan.set(null);
      const answer = await port.scanStart(ws, props.kind, allowGroups());
      scan.set({ scanId: answer.scanId!, url: answer.url! });
    });
  const live = useLiveSetup({
    sessionId: () => scan()?.scanId,
    status: (id) => port.scanStatus(ws, props.kind, id),
    cancel: (id) => port.scanCancel(ws, props.kind, id),
    onDone: () => props.onDone(),
  });
  const failed = () => (scan() && live.status()?.state === "failed" ? (live.status()?.reason ?? "unavailable") : undefined);
  const failure = () => {
    const reason = failed();
    if (!reason) return undefined;
    if (reason === "expired") return copy.feishuScanExpired;
    if (reason === "alreadyConnected") return copy.scanAlreadyConnected;
    if (reason === "denied") return copy.feishuScanDenied;
    if (reason === "larkUnsupported") return copy.feishuScanLark;
    return TEXT[props.kind].unavailable;
  };
  const manual = () => (
    <If when={props.onEnterManually}>
      <Button size="sm" variant="ghost" onPress={() => props.onEnterManually?.()}>
        {copy.feishuManualEntry}
      </Button>
    </If>
  );
  // Groups are configured per chat on hosts that have it (Feishu), and WeChat has none.
  const groups = () =>
    props.kind === "qq" || (props.kind === "feishu" && !props.scope.has("workspaceBotChatReception"));
  return (
    <View class="gap-3">
      <If when={!scan()}>
        <Hint text={TEXT[props.kind].hint} />
        <If when={groups()}>
          <Toggle
            label={copy.allowGroups}
            checked={allowGroups()}
            disabled={start.pending()}
            onChange={(on) => allowGroups.set(on)}
          />
        </If>
        <ErrorText text={start.error()} />
        <Buttons>
          <Button size="sm" disabled={!props.active || start.pending()} onPress={() => void begin()}>
            {copy.feishuScanStart}
          </Button>
          <Button size="sm" variant="ghost" disabled={start.pending()} onPress={() => props.onDone()}>
            Cancel
          </Button>
        </Buttons>
      </If>
      <If when={scan() && !failed()}>
        <QrCode value={scan()?.url ?? ""} label={TEXT[props.kind].label} />
        <Hint text={live.error() ? undefined : TEXT[props.kind].waiting} />
        <ErrorText text={live.error()} />
        <Buttons>
          <If when={live.error()}>
            <Button size="sm" disabled={!props.active} onPress={() => live.retry()}>
              {copy.feishuScanRetry}
            </Button>
          </If>
          <Button size="sm" variant="ghost" onPress={() => void openUrl(scan()!.url).catch(() => {})}>
            {TEXT[props.kind].open}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              live.stop();
              scan.set(null);
            }}
          >
            Cancel
          </Button>
        </Buttons>
      </If>
      <If when={failed()}>
        <ErrorText text={failure()} />
        <Buttons>
          <Button size="sm" disabled={!props.active || start.pending()} onPress={() => void begin()}>
            {copy.feishuScanRetry}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => props.onDone()}>
            Cancel
          </Button>
        </Buttons>
      </If>
      {manual()}
    </View>
  );
}

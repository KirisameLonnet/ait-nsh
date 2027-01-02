// The account's devices: split into This device and Other devices, with ID fingerprints,
// Copy device ID, and revocation for other devices (mirrors upstream `sharing/devices.tsx`).

import type { AccountNode } from "ait-client-core";
import { cleanup, Clipboard, computed, effect, signal, Text, token, View } from "nsh";

import {
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  Icon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  RotateCwIcon,
  SpringPress,
  tooltipBubble,
} from "@/ui";

import { AccountContext, errorText, signedIn, useAccount } from "./account";
import {
  SettingsAction,
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  settingsCardPadX,
} from "./settings-ui";

type AccountNodeWithFingerprint = AccountNode & { readonly fingerprint?: string | null };

const DEVICES_TIP =
  "Devices keep their private keys locally. The server verifies signatures so shares can be restricted to a specific device.";

const REVOKE_TIP = "Sign in again on that device to reconnect.";

/** Formats a device fingerprint (or canonical nodeId fallback) into 4-character middle-dot groups. */
export function formatDeviceFingerprint(
  device: Partial<Pick<AccountNodeWithFingerprint, "nodeId" | "fingerprint">> | null | undefined,
): string | null {
  const fingerprint = typeof device?.fingerprint === "string" ? device.fingerprint.trim() : "";
  const nodeId =
    typeof device?.nodeId === "string" ? device.nodeId.replace(/-/g, "").slice(0, 12).trim() : "";
  const raw = fingerprint || nodeId;
  if (!raw) return null;
  return raw.match(/.{1,4}/g)?.join("·") ?? raw;
}

function deviceFamily(platformName: string | null | undefined): {
  readonly label: string;
  readonly icon: typeof MonitorIcon;
} {
  const normalized = typeof platformName === "string" ? platformName : "";
  if (/web|browser/i.test(normalized)) {
    return { label: "Browser", icon: GlobeIcon };
  }
  if (/ios|android|iphone|ipad/i.test(normalized)) {
    return { label: "Mobile", icon: MonitorSmartphoneIcon };
  }
  return { label: "Desktop", icon: MonitorIcon };
}

export function normalizeDeviceRows(rows: unknown): AccountNodeWithFingerprint[] {
  if (!Array.isArray(rows)) return [];
  const valid: AccountNodeWithFingerprint[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const candidate = row as Partial<AccountNodeWithFingerprint>;
    const nodeId = typeof candidate.nodeId === "string" ? candidate.nodeId : "";
    valid.push({
      nodeId,
      name: typeof candidate.name === "string" ? candidate.name : "",
      platform: typeof candidate.platform === "string" ? candidate.platform : "",
      online: Boolean(candidate.online),
      current: Boolean(candidate.current),
      fingerprint: typeof candidate.fingerprint === "string" ? candidate.fingerprint : null,
    });
  }
  return valid;
}

export function AccountDevices() {
  const port = AccountContext();
  const view = useAccount(port);
  const devices = signal<AccountNodeWithFingerprint[]>([]);
  const busy = signal(false);
  const failure = signal<string | null>(null);
  const confirming = signal<string | null>(null);
  const copied = signal<string | null>(null);
  const owner = computed(() => (signedIn(view()) ? view()?.userName ?? null : null));
  const online = computed(() => view()?.phase === "online");

  let disposed = false;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    disposed = true;
    if (copyTimer) clearTimeout(copyTimer);
  });

  const load = async () => {
    const account = owner();
    busy.set(true);
    failure.set(null);
    try {
      const rows = typeof port.nodes === "function" ? await port.nodes() : [];
      if (!disposed && owner() === account) devices.set(normalizeDeviceRows(rows));
    } catch (error) {
      if (!disposed && owner() === account) failure.set(errorText(error));
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  effect(() => {
    online();
    const account = owner();
    queueMicrotask(() => {
      if (disposed) return;
      devices.set([]);
      confirming.set(null);
      copied.set(null);
      if (account != null) void load();
    });
  });

  const remove = async (nodeId: string) => {
    if (!nodeId) return;
    if (confirming() !== nodeId) {
      confirming.set(nodeId);
      return;
    }
    if (typeof port.removeNode !== "function") {
      failure.set("Revoking devices is unavailable.");
      confirming.set(null);
      return;
    }
    busy.set(true);
    try {
      await port.removeNode(nodeId);
      if (disposed) return;
      confirming.set(null);
      await load();
    } catch (error) {
      if (disposed) return;
      failure.set(errorText(error));
      busy.set(false);
    }
  };

  const handleCopy = async (nodeId: string) => {
    if (!nodeId) return;
    try {
      const result = await Clipboard.writeText(nodeId);
      if (disposed) return;
      if (result === "failed") {
        failure.set("Could not copy device ID.");
        return;
      }
      copied.set(nodeId);
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        if (!disposed && copied() === nodeId) copied.set(null);
      }, 2000);
    } catch (error) {
      if (!disposed) failure.set(errorText(error));
    }
  };

  const currentDevices = computed(() => devices().filter((d) => d.current));
  const otherDevices = computed(() => devices().filter((d) => !d.current));

  const renderRefreshButton = () => (
    <Button
      size="sm"
      variant="ghost"
      icon={RotateCwIcon}
      disabled={busy()}
      accessibilityLabel="Refresh devices"
      onPress={() => void load()}
    >
      {busy() ? "Refreshing..." : "Refresh"}
    </Button>
  );

  const renderDeviceRow = (device: () => AccountNodeWithFingerprint) => {
    const row = () => device();
    const family = () => deviceFamily(row()?.platform);
    const fingerprint = () => formatDeviceFingerprint(row());
    const displayName = () => row()?.name || "Unnamed device";
    const nodeId = () => row()?.nodeId ?? "";
    const isCopied = () => nodeId().length > 0 && copied() === nodeId();
    const isConfirming = () => nodeId().length > 0 && confirming() === nodeId();

    return (
      <View class="min-h-[52px] flex-row items-center justify-between gap-4 py-2.5">
        <View class="min-w-0 flex-1 flex-row items-center gap-3">
          <View class="shrink-0">
            <Icon icon={family().icon} size={16} tint={token("muted-foreground")} />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="truncate text-sm font-medium text-foreground">{displayName()}</Text>
            <View class="flex-row items-center gap-1.5">
              <Text class="min-w-0 shrink text-xs text-muted-foreground">
                {`${family().label} · ${row()?.platform || "unknown"} · ${
                  fingerprint() ? `Fingerprint ${fingerprint()}` : "Unverified"
                }`}
              </Text>
              <If when={nodeId().length > 0}>
                <SpringPress
                  compact
                  accessibilityLabel={`${isCopied() ? "Copied" : "Copy device ID"} · ${displayName()}`}
                  tooltip={tooltipBubble(isCopied() ? "Copied" : "Copy device ID")}
                  onPress={() => void handleCopy(nodeId())}
                  class="flex-row items-center gap-1 rounded px-1 py-0.5 hover:bg-foreground/6 active:bg-foreground/12"
                >
                  <Icon
                    icon={isCopied() ? CheckIcon : CopyIcon}
                    size={12}
                    tint={token(isCopied() ? "success" : "muted-foreground")}
                  />
                  <If when={isCopied()}>
                    <Text class="text-xs text-success">Copied</Text>
                  </If>
                </SpringPress>
              </If>
            </View>
          </View>
        </View>
        <View class="shrink-0 flex-row items-center justify-end gap-2">
          <If
            when={Boolean(row()?.current)}
            else={
              <View class="flex-row items-center gap-1.5">
                <If when={isConfirming()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy()}
                    onPress={() => confirming.set(null)}
                  >
                    Cancel
                  </Button>
                </If>
                <SettingsAction
                  label={isConfirming() ? "Confirm revocation" : "Revoke"}
                  accessibilityLabel={`${isConfirming() ? "Confirm revoking" : "Revoke"} ${displayName()}`}
                  destructive={isConfirming()}
                  disabled={busy() || nodeId().length === 0}
                  onPress={() => void remove(nodeId())}
                />
              </View>
            }
          >
            <Badge size="sm" class={row()?.online ? "text-success" : undefined}>
              {row()?.online ? "Online" : "Offline"}
            </Badge>
          </If>
        </View>
      </View>
    );
  };

  return (
    <SettingsPageBody>
      <If
        when={owner() != null}
        else={
          <SettingsGroup title="Devices" bare>
            <SettingsEmpty message="Sign in to see your account's devices." />
          </SettingsGroup>
        }
      >
        <If when={currentDevices().length > 0}>
          <SettingsGroup
            title="This device"
            tooltip={DEVICES_TIP}
            action={renderRefreshButton()}
          >
            <Each of={currentDevices()} key={(device, index) => device.nodeId || `current-${index}`}>
              {(device) => renderDeviceRow(device)}
            </Each>
          </SettingsGroup>
        </If>

        <If when={otherDevices().length > 0}>
          <SettingsGroup
            title="Other devices"
            description="Revoking a device stops new tickets and disconnects it from hosts."
            tooltip={REVOKE_TIP}
            action={currentDevices().length === 0 ? renderRefreshButton() : undefined}
          >
            <Each of={otherDevices()} key={(device, index) => device.nodeId || `other-${index}`}>
              {(device) => renderDeviceRow(device)}
            </Each>
          </SettingsGroup>
        </If>

        <If when={devices().length === 0}>
          <SettingsGroup
            title="Devices"
            tooltip={DEVICES_TIP}
            bare
            action={renderRefreshButton()}
          >
            <SettingsEmpty message={busy() ? "Loading…" : "No devices."} />
          </SettingsGroup>
        </If>
      </If>

      <If when={failure()}>
        {(text) => (
          <Text class={`${settingsCardPadX()} text-xs text-destructive`}>{text()}</Text>
        )}
      </If>
    </SettingsPageBody>
  );
}

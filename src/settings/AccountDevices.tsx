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
} from "@/ui";

import { AccountContext, errorText, signedIn, useAccount } from "./account";
import { isNarrow, SettingsCard, SettingsDivider } from "./settings-ui";

type AccountNodeWithFingerprint = AccountNode & { readonly fingerprint?: string | null };

/** Formats a device fingerprint (or canonical nodeId fallback) into 4-character middle-dot groups. */
export function formatDeviceFingerprint(
  device: Pick<AccountNodeWithFingerprint, "nodeId" | "fingerprint">,
): string | null {
  const raw = (device.fingerprint?.trim() || device.nodeId.replace(/-/g, "").slice(0, 12)).trim();
  if (!raw) return null;
  return raw.match(/.{1,4}/g)?.join("·") ?? raw;
}

function deviceFamily(platformName: string): {
  readonly label: string;
  readonly icon: typeof MonitorIcon;
} {
  if (/web|browser/i.test(platformName)) {
    return { label: "Browser", icon: GlobeIcon };
  }
  if (/ios|android|iphone|ipad/i.test(platformName)) {
    return { label: "Mobile", icon: MonitorSmartphoneIcon };
  }
  return { label: "Desktop", icon: MonitorIcon };
}

export function AccountDevices() {
  const port = AccountContext();
  const view = useAccount(port);
  const devices = signal<AccountNodeWithFingerprint[]>([]);
  const busy = signal(false);
  const failure = signal<string | null>(null);
  const confirming = signal<string | null>(null);
  const copied = signal<string | null>(null);
  const owner = computed(() => (signedIn(view()) ? view().userName : null));
  const online = computed(() => view().phase === "online");

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copyTimer) clearTimeout(copyTimer);
  });

  const load = async () => {
    const account = owner();
    busy.set(true);
    failure.set(null);
    try {
      const rows = await port.nodes();
      if (owner() === account) devices.set(rows);
    } catch (error) {
      if (owner() === account) failure.set(errorText(error));
    } finally {
      busy.set(false);
    }
  };
  effect(() => {
    online();
    const account = owner();
    queueMicrotask(() => {
      devices.set([]);
      confirming.set(null);
      copied.set(null);
      if (account != null) void load();
    });
  });

  const remove = async (nodeId: string) => {
    if (confirming() !== nodeId) {
      confirming.set(nodeId);
      return;
    }
    busy.set(true);
    try {
      await port.removeNode(nodeId);
      confirming.set(null);
      await load();
    } catch (error) {
      failure.set(errorText(error));
      busy.set(false);
    }
  };

  const handleCopy = (nodeId: string) => {
    void Clipboard.writeText(nodeId)
      .then(() => {
        copied.set(nodeId);
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          if (copied() === nodeId) copied.set(null);
        }, 2000);
      })
      .catch((error: unknown) => failure.set(errorText(error)));
  };

  const currentDevices = computed(() => devices().filter((d) => d.current));
  const otherDevices = computed(() => devices().filter((d) => !d.current));

  const renderDeviceRow = (device: () => AccountNodeWithFingerprint, index: () => number) => {
    const family = () => deviceFamily(device().platform);
    const fingerprint = () => formatDeviceFingerprint(device());
    const displayName = () => device().name || "Unnamed device";
    const isCopied = () => copied() === device().nodeId;
    const isConfirming = () => confirming() === device().nodeId;

    return (
      <View>
        <If when={index() > 0}>
          <SettingsDivider />
        </If>
        <View class="flex-row items-center gap-3 py-3">
          <Icon icon={family().icon} size={16} tint={token("muted-foreground")} />
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="line-clamp-1 text-sm font-medium text-foreground">{displayName()}</Text>
            <View class="flex-row flex-wrap items-center gap-1.5">
              <Text class="text-xs text-muted-foreground">
                {`${family().label} · ${device().platform || "unknown"} · ${
                  fingerprint() ? `Fingerprint ${fingerprint()}` : "Unverified"
                }`}
              </Text>
              <If when={device().nodeId.length > 0}>
                <SpringPress
                  compact
                  accessibilityLabel={`${isCopied() ? "Copied" : "Copy device ID"} · ${displayName()}`}
                  onPress={() => handleCopy(device().nodeId)}
                  class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-ait-hover"
                >
                  <Icon
                    icon={isCopied() ? CheckIcon : CopyIcon}
                    size={12}
                    tint={token(isCopied() ? "success" : "muted-foreground")}
                  />
                  <Text class={`text-xs ${isCopied() ? "text-success" : "text-muted-foreground"}`}>
                    {isCopied() ? "Copied" : "Copy device ID"}
                  </Text>
                </SpringPress>
              </If>
            </View>
          </View>
          <If
            when={device().current}
            else={
              <View class="flex-row items-center gap-1.5">
                <If when={isConfirming()}>
                  <Button size="sm" variant="ghost" disabled={busy()} onPress={() => confirming.set(null)}>
                    Cancel
                  </Button>
                </If>
                <Button
                  size="sm"
                  variant={isConfirming() ? "destructive" : isNarrow() ? "ghost" : "outline"}
                  disabled={busy()}
                  accessibilityLabel={`${isConfirming() ? "Confirm revoking" : "Revoke"} ${displayName()}`}
                  onPress={() => void remove(device().nodeId)}
                >
                  {isConfirming() ? "Confirm revocation" : "Revoke"}
                </Button>
              </View>
            }
          >
            <Badge size="sm" variant="outline">
              {device().online ? "Online" : "Offline"}
            </Badge>
          </If>
        </View>
      </View>
    );
  };

  return (
    <View class="gap-6">
      <If
        when={owner() != null}
        else={<Text class="text-sm text-muted-foreground">Sign in to see your account's devices.</Text>}
      >
        <View class="gap-1">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-semibold text-foreground">My devices</Text>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy()}
              accessibilityLabel="Refresh devices"
              onPress={() => void load()}
            >
              <View class="flex-row items-center gap-1.5">
                <Icon icon={RotateCwIcon} size={14} tint={token("muted-foreground")} />
                <Text class="text-xs text-muted-foreground">Refresh</Text>
              </View>
            </Button>
          </View>
          <Text class="text-xs text-muted-foreground">
            Devices keep their private keys locally. The server verifies signatures so shares can be
            restricted to a specific device.
          </Text>
        </View>

        <If when={currentDevices().length > 0}>
          <View class="gap-2">
            <Text class="text-xs font-semibold text-muted-foreground">This device</Text>
            <SettingsCard class="px-5 py-1">
              <Each of={currentDevices()} key={(device) => device.nodeId}>
                {(device, index) => renderDeviceRow(device, index)}
              </Each>
            </SettingsCard>
          </View>
        </If>

        <If when={otherDevices().length > 0}>
          <View class="gap-2">
            <Text class="text-xs font-semibold text-muted-foreground">Other devices</Text>
            <SettingsCard class="px-5 py-1">
              <Each of={otherDevices()} key={(device) => device.nodeId}>
                {(device, index) => renderDeviceRow(device, index)}
              </Each>
            </SettingsCard>
            <Text class="text-xs text-muted-foreground">
              Revoking a device stops new tickets and disconnects it from hosts. Sign in again on
              that device to reconnect.
            </Text>
          </View>
        </If>

        <If when={devices().length === 0}>
          <Text class="text-xs text-muted-foreground">{busy() ? "Loading…" : "No devices."}</Text>
        </If>
      </If>
      <If when={failure()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>
    </View>
  );
}

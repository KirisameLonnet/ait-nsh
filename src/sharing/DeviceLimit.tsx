// Device restriction display and picker for direct accepted shares, ported from upstream
// `vendor/ait/apps/mobile/src/components/sharing/device-limit.tsx`.

import { computed, Scroll, signal, Text, View } from "nsh";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Separator,
} from "@/ui";

import type { ShareRecentDevice, ShareSetting } from "./port";
import { useSharingPort } from "./state";

const UUID_PATTERN = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function deviceRestrictionLabel(device: ShareRecentDevice | undefined): string {
  if (!device) return "Specific device";
  const name = device.deviceName?.trim() || "Verified device";
  return `${name} only`;
}

export function DeviceLimitButton(props: {
  readonly serverId: string;
  readonly setting: ShareSetting;
  readonly devices: readonly ShareRecentDevice[];
  readonly verifiedClients: boolean;
  readonly disabled: boolean;
  readonly onChange: (deviceId: string | null, recipient?: string) => void;
}) {
  const port = useSharingPort();
  const open = signal(false);
  const recipient = signal<string | null>(null);
  const checking = signal(false);
  const checkError = signal<string | null>(null);

  const canLimit = computed(
    () =>
      props.setting.state === "accepted" &&
      props.setting.audience === "people" &&
      props.setting.shareId != null,
  );

  const openPicker = async () => {
    const shareId = props.setting.shareId;
    const center = port.account().centerUrl;
    if (!shareId || !center || checking()) return;
    checking.set(true);
    checkError.set(null);
    try {
      const sole = await port.soleRecipient(center, shareId);
      recipient.set(sole);
      open.set(true);
    } catch {
      recipient.set(null);
      checkError.set("Could not verify recipients.");
      if (props.setting.requiredDeviceId) {
        open.set(true);
      }
    } finally {
      checking.set(false);
    }
  };

  return (
    <If when={canLimit() || props.setting.requiredDeviceId != null}>
      <View class="shrink-0 flex-row items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={props.disabled || checking()}
          accessibilityLabel={`Device limit for ${props.setting.displayName || "share"}`}
          onPress={() => void openPicker()}
        >
          {props.setting.requiredDeviceId ? "Device" : "Limit device"}
        </Button>
        <If when={checkError()}>
          {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
        </If>
        <If when={open()}>
          <DevicePickerDialog
            setting={props.setting}
            devices={props.devices}
            verifiedClients={props.verifiedClients}
            recipient={recipient()}
            disabled={props.disabled}
            onChange={(deviceId, rec) => {
              open.set(false);
              props.onChange(deviceId, rec);
            }}
            onClose={() => open.set(false)}
          />
        </If>
      </View>
    </If>
  );
}

function DevicePickerDialog(props: {
  readonly setting: ShareSetting;
  readonly devices: readonly ShareRecentDevice[];
  readonly verifiedClients: boolean;
  readonly recipient: string | null;
  readonly disabled: boolean;
  readonly onChange: (deviceId: string | null, recipient?: string) => void;
  readonly onClose: () => void;
}) {
  const current = props.setting.requiredDeviceId ?? null;
  const selected = signal<string | null>(current);
  const manual = signal(false);
  const input = signal("");

  const matchingDevices = computed(() => {
    const rec = props.recipient;
    if (!rec) return [];
    return props.devices.filter(
      (device) => device.userId === rec && device.shareId === props.setting.shareId,
    );
  });

  const resolvedId = computed(() =>
    manual() ? input().trim().toLowerCase() : selected(),
  );
  const valid = computed(() => {
    if (!manual()) return true;
    const id = resolvedId();
    return id != null && UUID_PATTERN.test(id);
  });
  const canRestrict = computed(() => props.verifiedClients && props.recipient != null);

  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) props.onClose();
      }}
    >
      <DialogContent class="max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Limit to one device</DialogTitle>
          <DialogDescription>
            {canRestrict()
              ? "Allow this direct share only from a verified device of its sole recipient."
              : props.verifiedClients
                ? "Device limits apply only when a direct share has exactly one recipient. You can still clear the existing restriction."
                : "This server does not support verified device restrictions. You can still clear the existing restriction."}
          </DialogDescription>
        </DialogHeader>
        <Scroll style={{ maxHeight: 320 }}>
          <View class="gap-2 py-1">
            <Button
              size="sm"
              variant={!manual() && selected() === null ? "default" : "outline"}
              disabled={props.disabled}
              onPress={() => {
                manual.set(false);
                selected.set(null);
              }}
            >
              Any device
            </Button>
            <If when={canRestrict()}>
              <Each of={matchingDevices()} key={(device) => device.deviceId}>
                {(device) => (
                  <Button
                    size="sm"
                    variant={
                      !manual() && selected() === device().deviceId ? "default" : "outline"
                    }
                    disabled={props.disabled}
                    onPress={() => {
                      manual.set(false);
                      selected.set(device().deviceId);
                    }}
                  >
                    {device().deviceName?.trim() || device().deviceId}
                  </Button>
                )}
              </Each>
              <Separator />
              <Button
                size="sm"
                variant={manual() ? "secondary" : "ghost"}
                disabled={props.disabled}
                onPress={() => manual.set(!manual())}
              >
                Enter device UUID
              </Button>
              <If when={manual()}>
                <View class="gap-1">
                  <Input
                    size="sm"
                    accessibilityLabel="Device UUID"
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    value={input()}
                    disabled={props.disabled}
                    onValueChange={(next) => input.set(next)}
                  />
                  <If when={input().trim().length > 0 && !valid()}>
                    <Text class="text-xs text-destructive">
                      Enter a valid UUID.
                    </Text>
                  </If>
                </View>
              </If>
            </If>
          </View>
        </Scroll>
        <DialogFooter>
          <Button size="sm" variant="ghost" onPress={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={
              props.disabled ||
              !valid() ||
              (resolvedId() != null && !canRestrict())
            }
            onPress={() =>
              props.onChange(resolvedId(), resolvedId() ? (props.recipient ?? undefined) : undefined)
            }
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

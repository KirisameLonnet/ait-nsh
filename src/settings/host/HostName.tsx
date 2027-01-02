// The Host's label on this device, renamed as the original app's overview page does.

import { computed, signal, Text, View } from "nsh";

import { AitStoreContext, type HostProfile } from "@/contracts";
import { Button, Input } from "@/ui";

export function HostName(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = computed(() => store.hosts().find((one) => one.id === props.serverId));
  const draft = signal<{ readonly host: HostProfile; readonly value: string } | null>(null);
  const submit = () => {
    const current = draft();
    const name = current?.value.trim();
    draft.set(null);
    if (current && name && name !== current.host.name) store.upsertHost({ ...current.host, name });
  };
  return (
    <View class="gap-2">
      <If
        when={draft() !== null}
        else={
          <View class="flex-row justify-end">
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel="Edit label"
              onPress={() => {
                const current = host();
                if (current) draft.set({ host: current, value: current.name });
              }}
            >
              Rename
            </Button>
          </View>
        }
      >
        <Text class="text-sm font-medium text-foreground">Rename host</Text>
        <Input
          size="sm"
          accessibilityLabel="Host label"
          placeholder="My Host"
          value={draft()?.value ?? ""}
          onValueChange={(next) => draft.update((cur) => (cur ? { ...cur, value: next } : null))}
        />
        <View class="flex-row justify-end gap-2">
          <Button size="sm" variant="ghost" onPress={() => draft.set(null)}>
            Cancel
          </Button>
          <Button size="sm" disabled={!draft()?.value.trim()} onPress={submit}>
            Save name
          </Button>
        </View>
      </If>
    </View>
  );
}

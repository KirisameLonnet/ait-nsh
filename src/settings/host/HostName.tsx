// The Host's label on this device, renamed as the original app's overview page does.

import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button, Input } from "@/ui";

export function HostName(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = computed(() => store.hosts().find((one) => one.id === props.serverId));
  const draft = signal<string | null>(null);
  const submit = () => {
    const current = host();
    const name = draft()?.trim();
    draft.set(null);
    if (current && name && name !== current.name) store.upsertHost({ ...current, name });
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
              onPress={() => draft.set(host()?.name ?? "")}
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
          value={draft() ?? ""}
          onValueChange={(next) => draft.set(next)}
        />
        <View class="flex-row justify-end gap-2">
          <Button size="sm" variant="ghost" onPress={() => draft.set(null)}>
            Cancel
          </Button>
          <Button size="sm" disabled={!draft()?.trim()} onPress={submit}>
            Save name
          </Button>
        </View>
      </If>
    </View>
  );
}

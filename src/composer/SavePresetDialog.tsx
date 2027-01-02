// Borderless dialog/sheet for "Save as preset…" from the current model selection.

import { computed, horizontalSizeClass, linkedSignal, platform, signal, Text, View } from "nsh";

import type { ModelPreset, ModelPresetSource } from "@/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/ui";

import { validatePresetName } from "./model-presets";

export interface SavePresetDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly thinkingLabel?: string | null;
  readonly roleOverrideCount?: number;
  readonly existingPresets: readonly Pick<ModelPreset, "name" | "source">[];
  readonly targetSource?: ModelPresetSource;
  readonly native?: boolean;
  readonly onSave: (name: string) => Promise<void>;
}

export function SavePresetDialog(props: SavePresetDialogProps) {
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");
  const name = linkedSignal(() => {
    props.open;
    return "";
  });
  const dirty = linkedSignal(() => {
    props.open;
    return false;
  });
  const saving = signal(false);
  const submitError = linkedSignal<string | null>(() => {
    props.open;
    return null;
  });

  const validationError = computed(() =>
    validatePresetName(name(), props.existingPresets, {
      targetSource: props.targetSource,
      native: props.native,
    }),
  );

  const summaryText = computed(() => {
    const parts = [props.providerLabel, props.modelLabel];
    if (props.thinkingLabel) parts.push(props.thinkingLabel);
    if (props.roleOverrideCount && props.roleOverrideCount > 0) {
      parts.push(
        props.roleOverrideCount === 1
          ? "1 role override"
          : `${props.roleOverrideCount} role overrides`,
      );
    }
    return parts.filter(Boolean).join(" · ");
  });

  const canSave = () => !saving() && validationError() === null;

  const submit = async () => {
    dirty.set(true);
    if (!canSave()) return;
    saving.set(true);
    submitError.set(null);
    try {
      await props.onSave(name().trim());
      props.onOpenChange(false);
    } catch (error) {
      submitError.set(error instanceof Error ? error.message : String(error));
    } finally {
      saving.set(false);
    }
  };

  const body = () => (
    <View class="gap-3">
      <Text class="text-xs text-muted-foreground">{summaryText()}</Text>
      <View class="gap-1.5">
        <Input
          size="sm"
          testID="save-preset-name"
          accessibilityLabel="Preset name"
          placeholder={props.native ? "TeamDefault" : "Preset name"}
          value={name()}
          invalid={dirty() && validationError() !== null}
          onValueChange={(value) => {
            dirty.set(true);
            submitError.set(null);
            name.set(value);
          }}
          onSubmit={() => void submit()}
        />
        <If when={dirty() && validationError()}>
          {(err) => (
            <Text testID="save-preset-validation-error" class="text-xs text-destructive">
              {err()}
            </Text>
          )}
        </If>
        <If when={submitError()}>
          {(err) => (
            <Text testID="save-preset-submit-error" class="text-xs text-destructive">
              {err()}
            </Text>
          )}
        </If>
      </View>
    </View>
  );

  const footer = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button
        size="sm"
        variant="ghost"
        disabled={saving()}
        onPress={() => props.onOpenChange(false)}
      >
        Cancel
      </Button>
      <Button
        size="sm"
        testID="save-preset-submit"
        pending={saving()}
        disabled={!canSave()}
        onPress={() => void submit()}
      >
        Save preset
      </Button>
    </View>
  );

  return (
    <If
      when={isCompact()}
      else={
        <Dialog open={props.open} onOpenChange={(next) => !saving() && props.onOpenChange(next)}>
          <DialogContent width={400}>
            <DialogHeader>
              <DialogTitle>Save as preset</DialogTitle>
              <DialogDescription>Reuse this model and thinking choice later.</DialogDescription>
            </DialogHeader>
            {body()}
            <DialogFooter>{footer()}</DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet open={props.open} onOpenChange={(next) => !saving() && props.onOpenChange(next)}>
        <SheetContent side="bottom" detents={["medium"]}>
          <SheetHeader>
            <SheetTitle>Save as preset</SheetTitle>
            <SheetDescription>Reuse this model and thinking choice later.</SheetDescription>
          </SheetHeader>
          <View class="px-4 py-2">{body()}</View>
          <SheetFooter>{footer()}</SheetFooter>
        </SheetContent>
      </Sheet>
    </If>
  );
}

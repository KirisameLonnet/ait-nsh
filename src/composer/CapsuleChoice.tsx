// A row of capsules for one choice among a few: thinking level and response speed in the model menu.

import { colorScheme, token } from "nsh";

import { Toggle, ToggleGroup } from "@/ui";

export interface CapsuleChoiceProps {
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly value: string | undefined;
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly optionTestID?: (id: string) => string;
  /** Gets `undefined` when the chosen capsule is pressed again. */
  readonly onPick: (id: string | undefined) => void;
}

export function CapsuleChoice(props: CapsuleChoiceProps) {
  return (
    <ToggleGroup
      inset={false}
      class="w-full flex-wrap rounded-xl bg-foreground/6 p-0.5"
      style={{ borderWidth: 0 }}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      value={props.value ? [props.value] : []}
      onValueChange={(next) => props.onPick(next[0])}
    >
      <Each of={props.options} key={(o) => o.id}>
        {(option) => (
          <Toggle
            value={option().id}
            variant="ghost"
            size="sm"
            testID={props.optionTestID?.(option().id)}
            style={{ borderWidth: 0 }}
            pressedStyle={{
              backgroundColor: colorScheme() === "dark" ? token("ait-selected") : token("background"),
              boxShadow: "none",
            }}
            class="max-w-full grow rounded-full border-transparent px-1.5 text-muted-foreground hover:bg-foreground/6 aria-pressed:text-foreground"
          >
            {option().label}
          </Toggle>
        )}
      </Each>
    </ToggleGroup>
  );
}

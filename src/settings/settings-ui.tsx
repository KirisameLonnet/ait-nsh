// The rows and groups of a settings page. A wide pane frames a group as a card with controls at the
// right; a narrow one (a phone, a tablet upright, a narrow window) draws one level only: a tint
// without a frame, frameless choices whose whole row opens them, and actions as plain text.

import type { JSX } from "nsh";
import { horizontalSizeClass, signal, Text, View } from "nsh";

import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui";

/** Below this the settings pane is narrow, whatever the device. */
const NARROW_WIDTH = 600;

const paneWidth = signal(0);

/** The settings shell reports the width of its page. */
export function setSettingsPaneWidth(width: number) {
  paneWidth.set(width);
}

export const isNarrow = () =>
  horizontalSizeClass() === "compact" || (paneWidth() > 0 && paneWidth() < NARROW_WIDTH);

/** A group of rows: a framed card, on a narrow pane a tint without a frame. */
export function SettingsCard(props: { readonly class?: string; readonly children: JSX.Element }) {
  return (
    <View
      class={`rounded-lg ${isNarrow() ? "bg-muted" : "border border-border bg-card"} ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

/** A title with its control at the right; a control too wide for the row goes under the title. */
export function SettingsRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly trailing: JSX.Element;
}) {
  return (
    <View class="min-h-[52px] flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2.5 py-3">
      <View class="min-w-[140px] flex-1 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>
          {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
        </If>
      </View>
      <View class="shrink-0">{props.trailing}</View>
    </View>
  );
}

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export function ChoiceSelect(props: {
  readonly label: string;
  readonly value: string | null;
  readonly options: readonly Choice[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
  /** On a narrow pane, shown at the row's start: the trigger is then the whole row. */
  readonly title?: string;
}) {
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(next) => {
        if (next != null && next !== props.value) props.onChange(next);
      }}
    >
      {/* On a narrow screen the value and its arrow are the row itself: no box inside the card. */}
      <SelectTrigger
        size="sm"
        class={isNarrow() ? "w-full border-0 bg-transparent px-0" : "w-full"}
        accessibilityLabel={props.label}
      >
        <If when={props.title}>
          {(title) => <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{title()}</Text>}
        </If>
        <SelectValue placeholder={props.placeholder} />
      </SelectTrigger>
      <SelectContent>
        <Each of={props.options} key={(option) => option.value}>
          {(option) => <SelectItem value={option().value}>{option().label}</SelectItem>}
        </Each>
      </SelectContent>
    </Select>
  );
}

/** A titled choice: a dropdown beside the title, on a narrow pane one row that opens it. */
export function SettingsChoiceRow(props: {
  readonly title: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly onChange: (next: string) => void;
}) {
  return (
    <If
      when={isNarrow()}
      else={
        <SettingsRow
          title={props.title}
          trailing={
            <View class="w-[220px]">
              <ChoiceSelect
                label={props.title}
                value={props.value}
                options={props.options}
                onChange={props.onChange}
              />
            </View>
          }
        />
      }
    >
      <View class="min-h-[52px] justify-center">
        <ChoiceSelect
          title={props.title}
          label={props.title}
          value={props.value}
          options={props.options}
          onChange={props.onChange}
        />
      </View>
    </If>
  );
}

/** A secondary or destructive action: a button in a wide pane, a line of text in a narrow one. */
export function SettingsAction(props: {
  readonly label: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Button
      size="sm"
      variant={isNarrow() ? "ghost" : "outline"}
      class={isNarrow() ? "px-0" : undefined}
      disabled={props.disabled}
      pending={props.pending}
      accessibilityLabel={props.label}
      onPress={() => props.onPress()}
    >
      <Text
        class={`text-sm font-medium ${props.destructive ? "text-destructive" : "text-foreground"}`}
      >
        {props.label}
      </Text>
    </Button>
  );
}

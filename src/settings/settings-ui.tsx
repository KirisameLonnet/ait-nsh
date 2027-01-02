// The rows and groups of a settings page. A wide pane groups rows on a quiet tint, without a frame
// and without rules between them, with controls at the right. A narrow one (a phone, a tablet upright, a
// narrow window) draws one level only: a tint without a frame, single-line frameless choices (title left, muted value + chevron right, >=52pt
// tall, whole row clickable, no box/shadow), and right-aligned text actions.

import type { JSX } from "nsh";
import { horizontalSizeClass, signal, Text, token, View } from "nsh";

import { isMobileLayout } from "@/theme";
import {
  Button,
  ChevronDownIcon,
  Separator,
  Icon,
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui";

/** Below this the settings pane is narrow, whatever the device. */
const NARROW_WIDTH = 600;

const paneWidth = signal(0);

/** The settings shell reports the width of its page. */
export function setSettingsPaneWidth(width: number) {
  paneWidth.set(width);
}

export const isNarrow = () =>
  horizontalSizeClass() === "compact" || (paneWidth() > 0 && paneWidth() < NARROW_WIDTH);

/** A group of rows: one tint without a frame. */
export function SettingsCard(props: {
  readonly testID?: string;
  readonly class?: string;
  readonly children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      class={`rounded-2xl ${isNarrow() ? "bg-muted" : "bg-ait-card-header"} ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

/** The rule between two rows of a mobile pane's group; desktop separates rows by spacing. */
export function SettingsDivider() {
  return (
    <If when={isMobileLayout()}>
      <Separator />
    </If>
  );
}

/** A title with its control at the right; uniform >=52pt row height. */
export function SettingsRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly trailing: JSX.Element;
}) {
  return (
    <View class="min-h-[52px] flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <View class="min-w-[120px] flex-1 gap-0.5">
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
  /** On a narrow pane, renders as a single frameless picker row with this title on the left. */
  readonly title?: string;
}) {
  return (
    <If
      when={isNarrow() && props.title != null}
      else={
        <Select
          value={props.value}
          disabled={props.disabled}
          onValueChange={(next) => {
            if (next != null && next !== props.value) props.onChange(next);
          }}
        >
          <SelectTrigger
            size="sm"
            variant={isNarrow() ? "ghost" : "default"}
            class={isNarrow() ? "w-full border-0 bg-transparent px-0" : "w-full"}
            style={
              isNarrow()
                ? {
                    borderWidth: 0,
                    backgroundColor: "transparent",
                    boxShadow: "none",
                    paddingHorizontal: 0,
                    minHeight: 44,
                  }
                : undefined
            }
            accessibilityLabel={props.label}
          >
            <SelectValue placeholder={props.placeholder} />
          </SelectTrigger>
          <SelectContent>
            <Each of={props.options} key={(option) => option.value}>
              {(option) => <SelectItem value={option().value}>{option().label}</SelectItem>}
            </Each>
          </SelectContent>
        </Select>
      }
    >
      <NarrowChoiceRow
        title={props.title ?? props.label}
        value={props.value ?? ""}
        options={props.options}
        disabled={props.disabled}
        onChange={props.onChange}
      />
    </If>
  );
}

/**
 * A single-line frameless picker row for narrow screens: title on the left, muted current value +
 * small chevron on the right, entire row clickable (>=52pt), no box and no shadow.
 */
function NarrowChoiceRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
}) {
  const currentLabel = () =>
    props.options.find((opt) => opt.value === props.value)?.label ?? props.value;

  return (
    <Menu>
      <MenuTrigger disabled={props.disabled}>
        <View
          role="button"
          accessible
          focusable
          accessibilityLabel={`${props.title}: ${currentLabel()}`}
          class="min-h-[52px] flex-row items-center justify-between gap-3 py-3 active:opacity-70"
        >
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
            </If>
          </View>
          <View class="shrink-0 flex-row items-center gap-1.5">
            <Text class="text-sm text-muted-foreground">{currentLabel()}</Text>
            <Icon icon={ChevronDownIcon} size={14} tint={token("muted-foreground")} />
          </View>
        </View>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuRadioGroup
          value={props.value}
          onValueChange={(next) => {
            if (next != null && next !== props.value) props.onChange(next);
          }}
        >
          <Each of={props.options} key={(option) => option.value}>
            {(option) => <MenuRadioItem value={option().value}>{option().label}</MenuRadioItem>}
          </Each>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

/** A titled choice: a dropdown beside the title on desktop, a single frameless picker row on narrow. */
export function SettingsChoiceRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
}) {
  return (
    <If
      when={isNarrow()}
      else={
        <SettingsRow
          title={props.title}
          description={props.description}
          trailing={
            <View class="w-[220px]">
              <ChoiceSelect
                label={props.title}
                value={props.value}
                options={props.options}
                disabled={props.disabled}
                onChange={props.onChange}
              />
            </View>
          }
        />
      }
    >
      <NarrowChoiceRow
        title={props.title}
        description={props.description}
        value={props.value}
        options={props.options}
        disabled={props.disabled}
        onChange={props.onChange}
      />
    </If>
  );
}

/**
 * Segmented control row on desktop; on narrow screens automatically collapses 3+ options (which
 * would otherwise wrap onto a second line) into the same single-line "value + chevron" picker row
 * as `SettingsChoiceRow`, while keeping compact 2-option controls on one row.
 */
export function SettingsSegmentedRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly size?: "sm" | "md";
  readonly onChange: (next: string) => void;
}) {
  const collapseToPicker = () => isNarrow() && props.options.length >= 3;
  return (
    <If
      when={collapseToPicker()}
      else={
        <SettingsRow
          title={props.title}
          description={props.description}
          trailing={
            <SegmentedControl
              size={props.size ?? "md"}
              value={props.value}
              onValueChange={(val) => {
                if (val !== props.value) props.onChange(val);
              }}
            >
              <Each of={props.options} key={(option) => option.value}>
                {(option) => (
                  <SegmentedControlItem value={option().value}>
                    {option().label}
                  </SegmentedControlItem>
                )}
              </Each>
            </SegmentedControl>
          }
        />
      }
    >
      <NarrowChoiceRow
        title={props.title}
        description={props.description}
        value={props.value}
        options={props.options}
        onChange={props.onChange}
      />
    </If>
  );
}

/** A secondary or destructive action: a button in a wide pane, flush right-aligned text in a narrow one. */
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
      style={isNarrow() ? { paddingHorizontal: 0, minHeight: 40, height: 40 } : undefined}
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

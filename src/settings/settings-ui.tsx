// The rows and groups of a settings page. A wide pane groups rows on a quiet tint, without a frame
// and without rules between them, with controls aligned on the same right edge. A narrow pane
// (a phone, a tablet upright, a narrow window) uses the same structure with compact padding and
// single-line frameless pickers.

import type { JSX } from "nsh";
import { horizontalSizeClass, signal, Text, token, View } from "nsh";

import { designTokens, uiDensityScale } from "@/theme";
import {
  Button,
  ChevronDownIcon,
  ChevronRightIcon,
  Icon,
  type IconNode,
  InfoIcon,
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
  tooltipBubble,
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

/** Horizontal inset shared by group headers and card contents so titles align on one vertical line. */
export const settingsCardPadX = () => (isNarrow() ? "px-4" : "px-5");

/** Top-level vertical rhythm of every settings page. */
export function SettingsPageBody(props: {
  readonly testID?: string;
  readonly class?: string;
  readonly children: JSX.Element;
}) {
  return (
    <View testID={props.testID} class={`gap-6 ${props.class ?? ""}`.trim()}>
      {props.children}
    </View>
  );
}

/** A group of rows: one quiet tint without a frame and without dividers. */
export function SettingsCard(props: {
  readonly testID?: string;
  readonly class?: string;
  readonly children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      class={`rounded-2xl ${isNarrow() ? "bg-muted" : "bg-ait-card-header"} ${props.class ?? ""}`.trim()}
    >
      {props.children}
    </View>
  );
}

/** Rows are separated by uniform height and spacing, never by divider lines. */
export function SettingsDivider() {
  return null;
}

/** Quiet info glyph that reveals longer explanatory details on hover. */
export function SettingsInfoTip(props: { readonly text: string; readonly label?: string }) {
  return (
    <View
      accessible
      accessibilityLabel={props.label ?? "More information"}
      accessibilityDescription={props.text}
      tooltip={tooltipBubble(props.text, { rich: true })}
      class="shrink-0 items-center justify-center p-0.5"
    >
      <Icon icon={InfoIcon} size={designTokens().iconSize.sm} tint={token("muted-foreground")} />
    </View>
  );
}

export interface SettingsGroupProps {
  readonly title?: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly action?: JSX.Element;
  /** Optional element rendered between the header and the card (e.g. a borderless SearchInput). */
  readonly beforeCard?: JSX.Element;
  /** Render children without a card wrapper (e.g. frameless empty states), aligned to the same inset. */
  readonly bare?: boolean;
  readonly cardClass?: string;
  readonly children: JSX.Element;
}

/**
 * A titled group of settings: small muted heading (+ optional one-line description and right action)
 * left-aligned with the text inside the frameless `SettingsCard` below it.
 */
export function SettingsGroup(props: SettingsGroupProps) {
  return (
    <View class="gap-2">
      <If when={props.title != null || props.description != null || props.action != null}>
        <View class={`flex-row items-center justify-between gap-3 ${settingsCardPadX()}`}>
          <View class="min-w-0 flex-1 gap-0.5">
            <If when={props.title != null}>
              <View class="flex-row items-center gap-1.5">
                <Text class="text-xs font-medium text-muted-foreground">{props.title}</Text>
                <If when={props.tooltip != null}>
                  <SettingsInfoTip text={props.tooltip!} />
                </If>
              </View>
            </If>
            <If when={props.description != null}>
              <View class="flex-row items-center gap-1.5">
                <Text class="min-w-0 shrink text-xs text-muted-foreground">{props.description}</Text>
                <If when={props.title == null && props.tooltip != null}>
                  <SettingsInfoTip text={props.tooltip!} />
                </If>
              </View>
            </If>
          </View>
          <If when={props.action != null}>
            <View class="shrink-0">{props.action}</View>
          </If>
        </View>
      </If>
      <If when={props.beforeCard != null}>{props.beforeCard}</If>
      <If
        when={props.bare}
        else={
          <SettingsCard class={`${settingsCardPadX()} py-1.5 ${props.cardClass ?? ""}`.trim()}>
            {props.children}
          </SettingsCard>
        }
      >
        <View class={settingsCardPadX()}>{props.children}</View>
      </If>
    </View>
  );
}

/** Frameless empty state inside a `SettingsGroup bare`: short sentence and at most one action. */
export function SettingsEmpty(props: {
  readonly message: string;
  readonly action?: JSX.Element;
}) {
  return (
    <View class="items-start gap-2.5 py-2">
      <Text class="text-xs text-muted-foreground">{props.message}</Text>
      <If when={props.action != null}>{props.action}</If>
    </View>
  );
}

export interface SettingsRowProps {
  readonly leading?: JSX.Element;
  readonly title: string;
  readonly badge?: JSX.Element;
  readonly description?: string;
  readonly descriptionTone?: "muted" | "destructive" | "warning";
  /** Allow the title to wrap onto multiple lines instead of truncating to one line. */
  readonly wrapTitle?: boolean;
  /** Allow the description to wrap freely instead of clamping at two lines. */
  readonly wrapDescription?: boolean;
  /** Render the description in monospace (for paths, commands, and code). */
  readonly monoDescription?: boolean;
  /** Longer details moved out of the row description into a hover tooltip. */
  readonly tooltip?: string;
  readonly trailing?: JSX.Element;
  /** Makes the row pressable (for navigation or opening a detail sheet) with a trailing chevron. */
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
  /** Show a trailing chevron when `onPress` is set (defaults to `true` when `onPress` is provided). */
  readonly chevron?: boolean;
}

function descriptionToneClass(tone: SettingsRowProps["descriptionTone"]): string {
  if (tone === "destructive") return "text-destructive";
  if (tone === "warning") return "text-warning";
  return "text-muted-foreground";
}

function RowTextColumn(props: {
  readonly title: string;
  readonly badge?: JSX.Element;
  readonly description?: string;
  readonly descriptionTone?: SettingsRowProps["descriptionTone"];
  readonly wrapTitle?: boolean;
  readonly wrapDescription?: boolean;
  readonly monoDescription?: boolean;
  readonly tooltip?: string;
}) {
  return (
    <View class="min-w-0 flex-1 gap-0.5">
      <View class="flex-row items-center gap-2">
        <Text
          class={`min-w-0 shrink ${props.wrapTitle ? "" : "truncate "}text-sm font-medium text-foreground`.trim()}
        >
          {props.title}
        </Text>
        <If when={props.badge != null}>
          <View class="shrink-0">{props.badge}</View>
        </If>
        <If when={props.tooltip != null}>
          <SettingsInfoTip text={props.tooltip!} />
        </If>
      </View>
      <If when={props.description}>
        {(desc) => (
          <Text
            class={`${props.wrapDescription ? "" : "line-clamp-2 "}${props.monoDescription ? "font-mono " : ""}text-xs ${descriptionToneClass(props.descriptionTone)}`.trim()}
          >
            {desc()}
          </Text>
        )}
      </If>
    </View>
  );
}

/** A title + up to two lines of description with one right-aligned control; uniform >=52pt row height. */
export function SettingsRow(props: SettingsRowProps) {
  const showChevron = () => props.chevron ?? props.onPress != null;
  const rowMinH = () => Math.round(52 * uiDensityScale());
  const rowPadY = () => Math.round(10 * uiDensityScale());
  const chevronSize = () => Math.max(12, designTokens().iconSize.md - 1);

  return (
    <If
      when={props.onPress != null}
      else={
        <View
          class="flex-row items-center justify-between gap-4"
          style={{ minHeight: rowMinH(), paddingVertical: rowPadY() }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-3">
            <If when={props.leading != null}>
              <View class="shrink-0">{props.leading}</View>
            </If>
            <RowTextColumn
              title={props.title}
              badge={props.badge}
              description={props.description}
              descriptionTone={props.descriptionTone}
              wrapTitle={props.wrapTitle}
              wrapDescription={props.wrapDescription}
              monoDescription={props.monoDescription}
              tooltip={props.tooltip}
            />
          </View>
          <If when={props.trailing != null || showChevron()}>
            <View class="shrink-0 flex-row items-center justify-end gap-2">
              <If when={props.trailing != null}>{props.trailing}</If>
              <If when={showChevron()}>
                <Icon icon={ChevronRightIcon} size={chevronSize()} tint={token("muted-foreground")} />
              </If>
            </View>
          </If>
        </View>
      }
    >
      <If
        when={props.trailing != null}
        else={
          <View
            role="button"
            accessible
            focusable
            disabled={props.disabled}
            accessibilityLabel={props.accessibilityLabel ?? props.title}
            onPress={() => props.onPress?.()}
            class="-mx-2.5 flex-row items-center justify-between gap-4 rounded-xl px-2.5 hover:bg-foreground/6 active:bg-foreground/16"
            style={{ minHeight: rowMinH(), paddingVertical: rowPadY() }}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-3">
              <If when={props.leading != null}>
                <View class="shrink-0">{props.leading}</View>
              </If>
              <RowTextColumn
                title={props.title}
                badge={props.badge}
                description={props.description}
                descriptionTone={props.descriptionTone}
                wrapTitle={props.wrapTitle}
                wrapDescription={props.wrapDescription}
                monoDescription={props.monoDescription}
                tooltip={props.tooltip}
              />
            </View>
            <If when={showChevron()}>
              <View class="shrink-0">
                <Icon icon={ChevronRightIcon} size={chevronSize()} tint={token("muted-foreground")} />
              </View>
            </If>
          </View>
        }
      >
        <View
          class="-mx-2.5 flex-row items-center justify-between gap-3 rounded-xl px-2.5 hover:bg-foreground/6"
          style={{ minHeight: rowMinH() }}
        >
          <View
            role="button"
            accessible
            focusable
            disabled={props.disabled}
            accessibilityLabel={props.accessibilityLabel ?? props.title}
            onPress={() => props.onPress?.()}
            class="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-80"
            style={{ paddingVertical: rowPadY() }}
          >
            <If when={props.leading != null}>
              <View class="shrink-0">{props.leading}</View>
            </If>
            <RowTextColumn
              title={props.title}
              badge={props.badge}
              description={props.description}
              descriptionTone={props.descriptionTone}
              wrapTitle={props.wrapTitle}
              wrapDescription={props.wrapDescription}
              monoDescription={props.monoDescription}
              tooltip={props.tooltip}
            />
          </View>
          <View class="shrink-0 flex-row items-center justify-end gap-2">
            {props.trailing}
            <If when={showChevron()}>
              <View
                role="button"
                accessible={false}
                disabled={props.disabled}
                onPress={() => props.onPress?.()}
                class="items-center justify-center py-2 pl-0.5 active:opacity-70"
              >
                <Icon icon={ChevronRightIcon} size={chevronSize()} tint={token("muted-foreground")} />
              </View>
            </If>
          </View>
        </View>
      </If>
    </If>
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
            variant={isNarrow() ? "ghost" : "soft"}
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
 * A frameless picker row for narrow screens. The title and current value share the row, growing
 * vertically to keep long choices readable. The entire row is clickable (>=52pt).
 */
function NarrowChoiceRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly wrapDescription?: boolean;
  readonly value: string | null;
  readonly placeholder?: string;
  readonly options: readonly Choice[];
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
}) {
  const currentLabel = () => {
    if (props.value == null || props.value === "") return props.placeholder ?? "";
    return props.options.find((opt) => opt.value === props.value)?.label ?? props.value;
  };

  return (
    <Menu>
      <MenuTrigger disabled={props.disabled}>
        <View
          role="button"
          accessible
          focusable
          accessibilityLabel={`${props.title}: ${currentLabel()}`}
          class="min-h-[52px] w-full min-w-0 flex-row items-center justify-between gap-3 py-3 active:opacity-70"
        >
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => (
                <Text
                  class={`${props.wrapDescription ? "" : "line-clamp-2 "}text-xs text-muted-foreground`.trim()}
                >
                  {desc()}
                </Text>
              )}
            </If>
          </View>
          <View class="min-w-0 shrink-0 flex-row items-center gap-1.5" style={{ maxWidth: "55%" }}>
            <Text class="min-w-0 shrink text-right text-sm text-muted-foreground">{currentLabel()}</Text>
            <Icon icon={ChevronDownIcon} size={14} tint={token("muted-foreground")} class="shrink-0" />
          </View>
        </View>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuRadioGroup
          value={props.value ?? ""}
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
  readonly wrapDescription?: boolean;
  readonly value: string | null;
  readonly placeholder?: string;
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
          wrapDescription={props.wrapDescription}
          trailing={
            <View class="w-[220px]">
              <ChoiceSelect
                label={props.title}
                placeholder={props.placeholder}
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
        wrapDescription={props.wrapDescription}
        value={props.value}
        placeholder={props.placeholder}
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
  readonly wrapDescription?: boolean;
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
          wrapDescription={props.wrapDescription}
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
        wrapDescription={props.wrapDescription}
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
  readonly accessibilityLabel?: string;
  readonly icon?: IconNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <If
      when={isNarrow() && props.destructive}
      else={
        <Button
          size="sm"
          variant={isNarrow() ? "ghost" : props.destructive ? "destructive" : "outline"}
          icon={props.icon}
          style={isNarrow() ? { paddingHorizontal: 0, minHeight: 40, height: 40 } : undefined}
          disabled={props.disabled}
          pending={props.pending}
          accessibilityLabel={props.accessibilityLabel ?? props.label}
          onPress={() => props.onPress()}
        >
          {props.label}
        </Button>
      }
    >
      <Button
        size="sm"
        variant="ghost"
        icon={props.icon}
        style={{ paddingHorizontal: 0, minHeight: 40, height: 40 }}
        disabled={props.disabled}
        pending={props.pending}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        onPress={() => props.onPress()}
      >
        <Text class="text-xs font-medium text-destructive">{props.label}</Text>
      </Button>
    </If>
  );
}

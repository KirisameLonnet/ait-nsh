// Form-factor-aware shared UI wrappers and layout primitives over `shadcn-nsh`.
// Enforces separate mobile (touch / compact) and desktop (pointer / regular) specifications from
// `src/theme/design-tokens.ts` so neither layout leaks dimensions into the other.

import type { InputStyle, JSX, ViewProps, ViewStyle } from "nsh";
import { batch, cleanup, colorScheme, computed, linkedSignal, safeArea, Scroll, signal, split, Text, token, View, windowSize } from "nsh";
import {
  Attachment as BaseAttachment,
  type AttachmentProps,
  Badge as BaseBadge,
  type BadgeProps,
  Button as BaseButton,
  type ButtonProps as BaseButtonProps,
  Checkbox as BaseCheckbox,
  type CheckboxProps as BaseCheckboxProps,
  ContextMenu as BaseContextMenu,
  ContextMenuContent as BaseContextMenuContent,
  type ContextMenuContentProps as BaseContextMenuContentProps,
  type ContextMenuProps as BaseContextMenuProps,
  DialogContent as BaseDialogContent,
  type DialogContentProps,
  HoverCard as BaseHoverCard,
  HoverCardContent as BaseHoverCardContent,
  type HoverCardContentProps as BaseHoverCardContentProps,
  type HoverCardProps as BaseHoverCardProps,
  IconButton as BaseIconButton,
  type IconButtonProps as BaseIconButtonProps,
  Icon,
  type IconNode,
  Input as BaseInput,
  type InputProps,
  Menu as BaseMenu,
  type MenuProps as BaseMenuProps,
  MenuCheckboxItem as BaseMenuCheckboxItem,
  type MenuCheckboxItemProps,
  MenuContent as BaseMenuContent,
  type MenuContentProps,
  menuItemGlyph,
  menuItemLabel,
  menuItemNote,
  menuItemSize,
  MenuItem as BaseMenuItem,
  type MenuItemProps as BaseMenuItemProps,
  MenuRadioItem as BaseMenuRadioItem,
  type MenuRadioItemProps,
  MenuSeparator as BaseMenuSeparator,
  type MenuSeparatorProps,
  MenuSubTrigger as BaseMenuSubTrigger,
  type MenuSubTriggerProps,
  MenuTrigger as BaseMenuTrigger,
  type MenuTriggerProps as BaseMenuTriggerProps,
  PasswordInput as BasePasswordInput,
  type PasswordInputProps,
  PopoverContent as BasePopoverContent,
  type PopoverContentProps as BasePopoverContentProps,
  PopoverTrigger as BasePopoverTrigger,
  type PopoverTriggerProps as BasePopoverTriggerProps,
  RoundButton as BaseRoundButton,
  type RoundButtonProps,
  SegmentedControl as BaseSegmentedControl,
  type SegmentedControlProps,
  Select as BaseSelect,
  SelectContent as BaseSelectContent,
  type SelectContentProps as BaseSelectContentProps,
  type SelectProps as BaseSelectProps,
  Switch as BaseSwitch,
  type SwitchProps as BaseSwitchProps,
  SelectTrigger as BaseSelectTrigger,
  type SelectTriggerProps,
  Separator as BaseSeparator,
  type SeparatorProps,
  SheetContent as BaseSheetContent,
  type SheetContentProps,
} from "shadcn-nsh";

import {
  type ControlStep,
  designTokens,
  hitSlopFor,
  isMobileLayout,
  IS_APPLE_PLATFORM,
  activeThemeId,
  DEFAULT_THEME_ID,
  modalSurfaceStyle,
  needsDarkDefaultSwitchTrackContrast,
  overlayBackdropSurface,
} from "@/theme";

import { CheckIcon } from "./icons";
import { SpringPress } from "./surface-frame";

export type ButtonProps = BaseButtonProps & {
  /** Full pill corner radius (`999pt`), e.g. for primary confirmation actions on mobile cards. */
  readonly pill?: boolean;
};

// No control draws an edge: its fill tells it apart. `variant="outline"` is the quiet fill here.

/** A badge is a tint in its tone, never an outline. */
export function Badge(props: BadgeProps) {
  const [, rest] = split(props, ["variant"]);
  return <BaseBadge {...rest} />;
}

export type IconButtonProps = BaseIconButtonProps & {
  /** Circular outline/surface radius (`999pt`). */
  readonly round?: boolean;
};

export type MenuTriggerProps = BaseMenuTriggerProps & {
  readonly round?: boolean;
};

export type PopoverTriggerProps = BasePopoverTriggerProps & {
  readonly round?: boolean;
};

export function Button(props: ButtonProps) {
  const [own, rest] = split(props, ["pill", "size", "class", "style", "hitSlop"]);
  const step = (): ControlStep => own.size ?? "md";
  const resolvedVariant = () => (rest.variant === "outline" ? "secondary" : rest.variant);
  const surfaceClass = () => {
    const v = rest.variant ?? "default";
    if (v === "secondary" || v === "outline") {
      return "bg-ait-secondary border-transparent hover:bg-ait-selected active:border-transparent disabled:bg-ait-secondary disabled:border-transparent";
    }
    if (v === "ghost") return "hover:bg-ait-hover";
    return "";
  };
  const boxStyle = (): ViewStyle | null => {
    if (!isMobileLayout()) {
      return own.pill ? { borderRadius: designTokens().buttonRadius.pill } : null;
    }
    const t = designTokens("mobile");
    const h = t.buttonHeight[step()];
    const radius = own.pill ? t.buttonRadius.pill : t.buttonRadius[step()];
    return {
      minHeight: h,
      height: h,
      paddingHorizontal: t.buttonPaddingX[step()],
      borderRadius: radius,
    };
  };
  const resolvedHitSlop = () => {
    if (own.hitSlop != null) return own.hitSlop;
    const t = designTokens(isMobileLayout() ? "mobile" : "desktop");
    return hitSlopFor(t.buttonHeight[step()], t.minHitTarget);
  };
  return (
    <BaseButton
      {...rest}
      variant={resolvedVariant()}
      size={own.size}
      hitSlop={resolvedHitSlop()}
      class={`${surfaceClass()} ${own.class ?? ""}`.trim() || undefined}
      style={[boxStyle(), own.style ?? null]}
    />
  );
}

export function IconButton(props: IconButtonProps) {
  const [own, rest] = split(props, ["round", "size", "class", "style", "hitSlop"]);
  const step = (): ControlStep => own.size ?? "md";
  const resolvedVariant = () => (rest.variant === "outline" ? "secondary" : rest.variant);
  const surfaceClass = () => {
    const v = rest.variant ?? "ghost";
    if (v === "secondary" || v === "outline") {
      return "bg-ait-secondary border-transparent hover:bg-ait-selected active:border-transparent disabled:bg-ait-secondary disabled:border-transparent";
    }
    if (v === "ghost") return "hover:bg-ait-hover";
    return "";
  };
  const boxStyle = (): ViewStyle | null => {
    if (!isMobileLayout()) {
      return own.round ? { borderRadius: designTokens().buttonRadius.pill } : null;
    }
    const t = designTokens("mobile");
    const side = t.iconButtonSize[step()];
    const radius = own.round ? t.buttonRadius.pill : t.buttonRadius[step()];
    return {
      width: side,
      height: side,
      minWidth: side,
      minHeight: side,
      borderRadius: radius,
    };
  };
  const resolvedHitSlop = () => {
    if (own.hitSlop != null) return own.hitSlop;
    const t = designTokens(isMobileLayout() ? "mobile" : "desktop");
    return hitSlopFor(t.iconButtonSize[step()], t.minHitTarget);
  };
  return (
    <BaseIconButton
      {...rest}
      variant={resolvedVariant()}
      size={own.size}
      hitSlop={resolvedHitSlop()}
      class={`${surfaceClass()} ${own.class ?? ""}`.trim() || undefined}
      style={[boxStyle(), own.style ?? null]}
    />
  );
}

export function RoundButton(props: RoundButtonProps) {
  const [own, rest] = split(props, ["diameter", "class", "hitSlop"]);
  const diameter = () =>
    own.diameter ?? (isMobileLayout() ? designTokens("mobile").roundActionDiameter : undefined);
  const surfaceClass = () => {
    const v = rest.variant ?? "default";
    if (v === "secondary") {
      return "bg-ait-secondary border-transparent hover:bg-ait-selected active:border-transparent disabled:bg-ait-secondary disabled:border-transparent";
    }
    return "";
  };
  const resolvedHitSlop = () => {
    if (own.hitSlop != null) return own.hitSlop;
    const t = designTokens(isMobileLayout() ? "mobile" : "desktop");
    const d = diameter() ?? t.roundActionDiameter;
    return hitSlopFor(d, t.minHitTarget);
  };
  return (
    <BaseRoundButton
      {...rest}
      diameter={diameter()}
      hitSlop={resolvedHitSlop()}
      class={`${surfaceClass()} ${own.class ?? ""}`.trim() || undefined}
    />
  );
}

export function MenuTrigger(props: MenuTriggerProps) {
  const [own, rest] = split(props, ["class", "style", "size", "round", "hitSlop"]);
  const step = (): ControlStep => own.size ?? "md";
  const resolvedVariant = () => (rest.variant === "outline" ? "secondary" : rest.variant);
  const iconOnly = () => rest.icon != null && rest.children == null;
  const iconOnlyGhost = () => !rest.disabled && rest.variant === "ghost" && iconOnly();
  const surfaceClass = () => {
    if (rest.variant === "secondary" || rest.variant === "outline") {
      return "bg-ait-secondary border-transparent hover:bg-ait-selected active:border-transparent disabled:bg-ait-secondary disabled:border-transparent";
    }
    if (rest.variant === "ghost") return "hover:bg-ait-hover";
    return "";
  };
  const boxStyle = (): ViewStyle | null => {
    if (!isMobileLayout()) {
      return own.round && iconOnly() ? { borderRadius: designTokens().buttonRadius.pill } : null;
    }
    const t = designTokens("mobile");
    if (iconOnly()) {
      const side = t.iconButtonSize[step()];
      return {
        width: side,
        height: side,
        minWidth: side,
        minHeight: side,
        paddingHorizontal: 0,
        borderRadius: own.round ? t.buttonRadius.pill : t.buttonRadius[step()],
      };
    }
    if (typeof rest.children === "string") {
      const h = t.buttonHeight[step()];
      return {
        minHeight: h,
        height: h,
        paddingHorizontal: t.buttonPaddingX[step()],
        borderRadius: t.buttonRadius[step()],
      };
    }
    return null;
  };
  const resolvedHitSlop = () => {
    if (own.hitSlop != null) return own.hitSlop;
    if (!iconOnly() && typeof rest.children !== "string") return undefined;
    const t = designTokens(isMobileLayout() ? "mobile" : "desktop");
    const side = iconOnly() ? t.iconButtonSize[step()] : t.buttonHeight[step()];
    return hitSlopFor(side, t.minHitTarget);
  };
  const combinedClass = () =>
    [iconOnlyGhost() ? "tint-muted-foreground" : "", surfaceClass(), own.class ?? ""]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <BaseMenuTrigger
      {...rest}
      variant={resolvedVariant()}
      size={own.size}
      hitSlop={resolvedHitSlop()}
      class={combinedClass()}
      style={[boxStyle(), own.style ?? null]}
    />
  );
}

export function PopoverTrigger(props: PopoverTriggerProps) {
  const [own, rest] = split(props, ["class", "style", "size", "round", "hitSlop"]);
  const step = (): ControlStep => own.size ?? "md";
  const resolvedVariant = () => (rest.variant === "outline" ? "secondary" : rest.variant);
  const iconOnly = () => rest.icon != null && rest.children == null;
  const iconOnlyGhost = () => !rest.disabled && rest.variant === "ghost" && iconOnly();
  const surfaceClass = () => {
    if (rest.variant === "secondary" || rest.variant === "outline") {
      return "bg-ait-secondary border-transparent hover:bg-ait-selected active:border-transparent disabled:bg-ait-secondary disabled:border-transparent";
    }
    if (rest.variant === "ghost") return "hover:bg-ait-hover";
    return "";
  };
  const boxStyle = (): ViewStyle | null => {
    if (!isMobileLayout()) {
      return own.round && iconOnly() ? { borderRadius: designTokens().buttonRadius.pill } : null;
    }
    const t = designTokens("mobile");
    if (iconOnly()) {
      const side = t.iconButtonSize[step()];
      return {
        width: side,
        height: side,
        minWidth: side,
        minHeight: side,
        paddingHorizontal: 0,
        borderRadius: own.round ? t.buttonRadius.pill : t.buttonRadius[step()],
      };
    }
    if (typeof rest.children === "string") {
      const h = t.buttonHeight[step()];
      return {
        minHeight: h,
        height: h,
        paddingHorizontal: t.buttonPaddingX[step()],
        borderRadius: t.buttonRadius[step()],
      };
    }
    return null;
  };
  const resolvedHitSlop = () => {
    if (own.hitSlop != null) return own.hitSlop;
    if (!iconOnly() && typeof rest.children !== "string") return undefined;
    const t = designTokens(isMobileLayout() ? "mobile" : "desktop");
    const side = iconOnly() ? t.iconButtonSize[step()] : t.buttonHeight[step()];
    return hitSlopFor(side, t.minHitTarget);
  };
  const combinedClass = () =>
    [iconOnlyGhost() ? "tint-muted-foreground" : "", surfaceClass(), own.class ?? ""]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <BasePopoverTrigger
      {...rest}
      variant={resolvedVariant()}
      size={own.size}
      hitSlop={resolvedHitSlop()}
      class={combinedClass()}
      style={[boxStyle(), own.style ?? null]}
    />
  );
}

export function SelectTrigger(props: SelectTriggerProps) {
  const [own, rest] = split(props, ["size", "style"]);
  const step = (): ControlStep => own.size ?? "md";
  const boxStyle = (): ViewStyle => {
    if (!isMobileLayout()) return { minWidth: 0 };
    const t = designTokens("mobile");
    return {
      minWidth: 0,
      minHeight: t.inputHeight[step()],
      borderRadius: t.inputRadius,
    };
  };
  return <BaseSelectTrigger variant="soft" {...rest} size={own.size} style={[boxStyle(), own.style ?? null]} />;
}

export function Input(props: InputProps) {
  const [own, rest] = split(props, ["size", "style"]);
  const step = (): ControlStep => own.size ?? "md";
  const boxStyle = (): InputStyle => {
    const placeholder: InputStyle = { placeholderColor: token("ait-placeholder") };
    if (!isMobileLayout()) return placeholder;
    const t = designTokens("mobile");
    if (rest.multiline) return { ...placeholder, borderRadius: t.inputRadius };
    return { ...placeholder, minHeight: t.inputHeight[step()], borderRadius: t.inputRadius };
  };
  return <BaseInput variant="soft" {...rest} size={own.size} style={[boxStyle(), own.style ?? null]} />;
}

/**
 * A search or filter field: a faint fill and no border, also while it has the keys, when the fill
 * deepens a step. The caret and the fill say where typing goes.
 */
export function SearchInput(props: Omit<InputProps, "variant" | "multiline">) {
  const [own, rest] = split(props, ["focusStyle", "focusVisibleStyle"]);
  const noRing = () => ({
    borderWidth: 0,
    borderColor: "transparent",
    outlineWidth: 0,
    outlineColor: "transparent",
    boxShadow: "none",
    backgroundColor: token("ait-selected"),
  });
  return (
    <Input
      {...rest}
      variant="soft"
      focusStyle={[noRing(), own.focusStyle ?? null]}
      focusVisibleStyle={[noRing(), own.focusVisibleStyle ?? null]}
    />
  );
}

export function PasswordInput(props: PasswordInputProps) {
  const [own, rest] = split(props, ["size", "style"]);
  const step = (): ControlStep => own.size ?? "md";
  const boxStyle = (): InputStyle => {
    const placeholder: InputStyle = { placeholderColor: token("ait-placeholder") };
    if (!isMobileLayout()) return placeholder;
    const t = designTokens("mobile");
    return { ...placeholder, minHeight: t.inputHeight[step()], borderRadius: t.inputRadius };
  };
  return <BasePasswordInput {...rest} size={own.size} style={[boxStyle(), own.style ?? null]} />;
}

export function Separator(props: SeparatorProps) {
  const [own, rest] = split(props, ["class"]);
  // Phone: ultra-faint inset hairline inside dense cards only.
  return (
    <BaseSeparator
      {...rest}
      class={`bg-ait-divider ${isMobileLayout() ? "opacity-30" : ""} ${own.class ?? ""}`.trim()}
    />
  );
}

export function SegmentedControl(props: SegmentedControlProps) {
  const [own, rest] = split(props, ["size", "style"]);
  const effectiveSize = (): "sm" | "md" | "lg" => {
    const raw = (typeof own.size === "function" ? own.size() : own.size) ?? "md";
    return isMobileLayout() && raw === "sm" ? "md" : raw;
  };
  return (
    <BaseSegmentedControl
      {...rest}
      size={effectiveSize}
      style={[isMobileLayout() ? { minHeight: 40 } : null, own.style ?? null]}
    />
  );
}

export function SheetContent(props: SheetContentProps) {
  const [own, rest] = split(props, ["side", "style"]);
  const sheetStyle = (): ViewStyle => {
    if (!isMobileLayout()) return modalSurfaceStyle();
    const side = own.side ?? "bottom";
    const t = designTokens("mobile");
    const curve: ViewStyle = IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {};
    if (side === "bottom") {
      return {
        ...modalSurfaceStyle(),
        borderTopLeftRadius: t.sheetTopRadius,
        borderTopRightRadius: t.sheetTopRadius,
        ...curve,
      };
    }
    return { ...modalSurfaceStyle(), ...curve };
  };
  return <BaseSheetContent {...rest} side={own.side} style={[sheetStyle(), own.style ?? null]} />;
}

export function DialogContent(props: DialogContentProps) {
  const [own, rest] = split(props, ["style"]);
  const dialogStyle = (): ViewStyle => ({
    ...modalSurfaceStyle(),
    borderRadius: designTokens().dialogRadius,
    ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
  });
  return <BaseDialogContent {...rest} style={[dialogStyle(), own.style ?? null]} />;
}

// Keep the window as an upper bound even before the anchor has been measured.
function popupViewport(padding: number) {
  const win = windowSize();
  const inset = safeArea();
  return {
    maxWidth: Math.max(1, win.width - inset.left - inset.right - 2 * padding),
    maxHeight: Math.max(1, win.height - inset.top - inset.bottom - 2 * padding),
  };
}

export type PopoverContentProps = BasePopoverContentProps & {
  /** Disable for a panel with its own scrolling list and fixed headers. */
  readonly scrollable?: boolean;
};

export function PopoverContent(props: PopoverContentProps) {
  const [own, rest] = split(props, [
    "style", "popupMacos", "collisionPadding", "onPosition", "scrollable", "children",
  ]);
  const surface = computed(() => overlayBackdropSurface());
  const padding = () => own.collisionPadding ?? (isMobileLayout() ? 16 : 12);
  const viewport = computed(() => popupViewport(padding()));
  const availableHeight = linkedSignal(() => viewport().maxHeight);
  return (
    <BasePopoverContent
      {...rest}
      collisionPadding={padding()}
      popupMacos={own.popupMacos ?? surface().popupMacos}
      onPosition={(position) => {
        if (position.available.height > 0) availableHeight.set(position.available.height);
        own.onPosition?.(position);
      }}
      style={[
        surface().style,
        { maxWidth: viewport().maxWidth, maxHeight: Math.min(viewport().maxHeight, availableHeight()) },
        own.style ?? null,
      ]}
    >
      <If when={own.scrollable !== false} else={own.children}>
        <Scroll bounces={false} class="min-h-0 min-w-0 shrink">
          {own.children}
        </Scroll>
      </If>
    </BasePopoverContent>
  );
}

export type HoverCardContentProps = BaseHoverCardContentProps;

export function HoverCardContent(props: HoverCardContentProps) {
  const [own, rest] = split(props, ["style", "popupMacos"]);
  const surface = computed(() => overlayBackdropSurface());
  return (
    <BaseHoverCardContent
      {...rest}
      popupMacos={own.popupMacos ?? surface().popupMacos}
      style={[surface().style, popupViewport(rest.collisionPadding ?? 12), own.style ?? null]}
    />
  );
}

// ============================================================================
// Shared Form-Factor Layout Primitives
// ============================================================================

export interface ActionClusterProps extends ViewProps {
  readonly children?: JSX.Element;
}

/** Adjacent toolbar buttons with guaranteed form-factor separation (8pt mobile / 6pt desktop). */
export function ActionCluster(props: ActionClusterProps) {
  const [own, rest] = split(props, ["class", "style", "children"]);
  return (
    <View
      {...rest}
      class={`flex-row items-center ${own.class ?? ""}`.trim()}
      style={[{ gap: designTokens().toolbarGap }, own.style ?? null]}
    >
      {own.children}
    </View>
  );
}

export interface ActionBarProps extends ViewProps {
  readonly children?: JSX.Element;
}

/** Bottom button bar for cards, approvals, and dialogs with thumb-friendly mobile rhythm. */
export function ActionBar(props: ActionBarProps) {
  const [own, rest] = split(props, ["class", "style", "children"]);
  const barStyle = (): ViewStyle =>
    isMobileLayout()
      ? { gap: 10, paddingTop: 8 }
      : { gap: 12, paddingTop: 4 };
  return (
    <View
      {...rest}
      class={`flex-row flex-wrap items-center justify-end ${own.class ?? ""}`.trim()}
      style={[barStyle(), own.style ?? null]}
    >
      {own.children}
    </View>
  );
}

export interface ListRowProps extends ViewProps {
  readonly active?: boolean;
  readonly twoLine?: boolean;
  readonly spring?: boolean;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly children?: JSX.Element;
}

/** Shared list item container with separate mobile (48/64pt) and desktop (34/48pt) rhythm. */
export function ListRow(props: ListRowProps) {
  const [own, rest] = split(props, [
    "active",
    "twoLine",
    "spring",
    "disabled",
    "onPress",
    "class",
    "style",
    "children",
  ]);
  const rowStyle = (): ViewStyle => {
    const t = designTokens();
    return {
      minHeight: own.twoLine ? t.listRowTwoLineMinHeight : t.listRowMinHeight,
      paddingHorizontal: t.listRowPaddingX,
      paddingVertical: t.listRowPaddingY,
      borderRadius: t.listRowRadius,
    };
  };
  const cls = () =>
    `flex-row items-center ${own.active ? "bg-ait-selected" : "hover:bg-ait-hover active:bg-ait-hover"} ${own.class ?? ""}`.trim();

  return (
    <If
      when={own.spring}
      else={
        <View
          {...rest}
          role={rest.role ?? (own.onPress ? "button" : undefined)}
          disabled={own.disabled}
          onPress={own.onPress}
          class={cls()}
          style={[rowStyle(), own.style ?? null]}
        >
          {own.children}
        </View>
      }
    >
      <SpringPress
        {...rest}
        compact
        disabled={own.disabled}
        onPress={own.onPress}
        class={cls()}
        style={[rowStyle(), own.style ?? null]}
      >
        {own.children}
      </SpringPress>
    </If>
  );
}

export interface SectionHeaderProps extends ViewProps {
  readonly title: string;
  readonly trailing?: JSX.Element;
}

/** Quiet section heading separated by whitespace (20/8pt mobile, 16/6pt desktop). */
export function SectionHeader(props: SectionHeaderProps) {
  const [own, rest] = split(props, ["title", "trailing", "class", "style"]);
  const headerStyle = (): ViewStyle => {
    const t = designTokens();
    return {
      paddingTop: t.sectionHeaderTop,
      paddingBottom: t.sectionHeaderBottom,
      paddingHorizontal: t.listRowPaddingX,
    };
  };
  return (
    <View
      {...rest}
      class={`flex-row items-center justify-between gap-2 ${own.class ?? ""}`.trim()}
      style={[headerStyle(), own.style ?? null]}
    >
      <Text class="text-xs font-medium text-muted-foreground">{own.title}</Text>
      <If when={own.trailing}>{(el) => el()}</If>
    </View>
  );
}

const openMenusSig = signal(0);
const menuEpochSig = signal(0);

/** True while any Menu, ContextMenu, or Select dropdown is open across the app. */
export const anyMenuOpen = () => openMenusSig() > 0;

function createMenuOpenTracker() {
  let counted = false;
  const setOpen = (open: boolean) => {
    if (open === counted) return;
    counted = open;
    batch(() => {
      openMenusSig.update((n) => Math.max(0, n + (open ? 1 : -1)));
      if (open) menuEpochSig.update((n) => n + 1);
    });
  };
  cleanup(() => setOpen(false));
  return setOpen;
}

export type MenuProps = BaseMenuProps;

export function Menu(props: MenuProps) {
  const track = createMenuOpenTracker();
  const [own, rest] = split(props, ["onOpenChange", "onOpen", "onClose"]);
  return (
    <BaseMenu
      {...rest}
      onOpenChange={(open, details) => {
        track(open);
        own.onOpenChange?.(open, details);
      }}
      onOpen={() => {
        track(true);
        own.onOpen?.();
      }}
      onClose={() => {
        track(false);
        own.onClose?.();
      }}
    />
  );
}

export type ContextMenuProps = BaseContextMenuProps;

export function ContextMenu(props: ContextMenuProps) {
  const track = createMenuOpenTracker();
  const [own, rest] = split(props, ["onOpenChange", "onOpen", "onClose"]);
  return (
    <BaseContextMenu
      {...rest}
      onOpenChange={(open, details) => {
        track(open);
        own.onOpenChange?.(open, details);
      }}
      onOpen={() => {
        track(true);
        own.onOpen?.();
      }}
      onClose={() => {
        track(false);
        own.onClose?.();
      }}
    />
  );
}

export type SelectProps = BaseSelectProps;

export function Select(props: SelectProps) {
  const track = createMenuOpenTracker();
  const [own, rest] = split(props, ["onOpenChange", "onOpen", "onClose"]);
  return (
    <BaseSelect
      {...rest}
      onOpenChange={(open, details) => {
        track(open);
        own.onOpenChange?.(open, details);
      }}
      onOpen={() => {
        track(true);
        own.onOpen?.();
      }}
      onClose={() => {
        track(false);
        own.onClose?.();
      }}
    />
  );
}

export type HoverCardProps = BaseHoverCardProps;

/**
 * Dismisses immediately whenever any menu opens and stays suppressed while a menu is open.
 */
export function HoverCard(props: HoverCardProps) {
  const [own, rest] = split(props, ["open", "defaultOpen", "onOpenChange"]);
  const internalOpen = linkedSignal(() => {
    menuEpochSig();
    return false;
  });
  if (own.defaultOpen && !anyMenuOpen()) internalOpen.set(true);
  const effectiveOpen = () =>
    anyMenuOpen() ? false : own.open != null ? own.open : internalOpen();

  return (
    <BaseHoverCard
      {...rest}
      open={effectiveOpen()}
      onOpenChange={(next, details) => {
        if (next && anyMenuOpen()) return;
        internalOpen.set(next);
        own.onOpenChange?.(next, details);
      }}
    />
  );
}

const MOBILE_MENU_ROW: ViewStyle = {
  minHeight: 38,
  paddingHorizontal: 10,
  paddingVertical: 6,
  borderRadius: 8,
  gap: 8,
};

/** A desktop menu is as wide as its labels; a long description wraps instead of widening it. */
const MENU_MAX_WIDTH = 320;

export function MenuContent(props: MenuContentProps) {
  const [own, rest] = split(props, [
    "sideOffset",
    "collisionPadding",
    "minWidth",
    "popupStyle",
    "popupMacos",
  ]);
  const mobile = () => isMobileLayout();
  const surface = computed(() => overlayBackdropSurface());
  return (
    <BaseMenuContent
      {...rest}
      sideOffset={own.sideOffset ?? (mobile() ? 8 : 4)}
      collisionPadding={own.collisionPadding ?? (mobile() ? 16 : undefined)}
      minWidth={own.minWidth ?? (mobile() ? 210 : undefined)}
      popupMacos={own.popupMacos ?? surface().popupMacos}
      popupStyle={[
        mobile()
          ? { ...surface().style, padding: 6, maxWidth: 264, borderRadius: 14 }
          : { ...surface().style, maxWidth: MENU_MAX_WIDTH },
        own.popupStyle ?? null,
      ]}
    />
  );
}

export type ContextMenuContentProps = BaseContextMenuContentProps;

export function ContextMenuContent(props: ContextMenuContentProps) {
  const [own, rest] = split(props, ["sideOffset", "collisionPadding", "popupStyle", "popupMacos"]);
  const mobile = () => isMobileLayout();
  const surface = computed(() => overlayBackdropSurface());
  return (
    <BaseContextMenuContent
      {...rest}
      sideOffset={own.sideOffset ?? (mobile() ? 8 : 4)}
      collisionPadding={own.collisionPadding ?? (mobile() ? 16 : undefined)}
      popupMacos={own.popupMacos ?? surface().popupMacos}
      popupStyle={[
        mobile()
          ? { ...surface().style, padding: 6, maxWidth: 264, borderRadius: 14 }
          : { ...surface().style, maxWidth: MENU_MAX_WIDTH },
        own.popupStyle ?? null,
      ]}
    />
  );
}

export type SelectContentProps = BaseSelectContentProps;

export function SelectContent(props: SelectContentProps) {
  const [own, rest] = split(props, ["popupStyle", "popupMacos"]);
  const surface = computed(() => overlayBackdropSurface());
  return (
    <BaseSelectContent
      {...rest}
      popupMacos={own.popupMacos ?? surface().popupMacos}
      popupStyle={[surface().style, { maxWidth: popupViewport(rest.collisionPadding ?? 12).maxWidth }, own.popupStyle ?? null]}
    />
  );
}

export type MenuItemProps = BaseMenuItemProps & {
  /** Short muted note shown at the trailing edge of the row (e.g. a 7-char ID). */
  readonly hint?: string;
};

// The default bare string label is non-shrinking and one line. Give long actions
// the available row width so their distinguishing words can wrap.
function menuLabel(children: JSX.Element, icon?: MenuItemProps["icon"], description?: string) {
  if (icon || description != null || typeof children !== "string") return children;
  return <Text class="min-w-0 grow shrink" style={{ fontSize: menuItemSize.font }}>{children}</Text>;
}

export function MenuRadioItem(props: MenuRadioItemProps) {
  const [own, rest] = split(props, ["children"]);
  return (
    <BaseMenuRadioItem {...rest}>
      {menuLabel(own.children, rest.icon, rest.description)}
    </BaseMenuRadioItem>
  );
}

export function MenuItem(props: MenuItemProps) {
  const [own, rest] = split(props, ["style", "hint", "icon", "children"]);
  return (
    <If
      when={own.hint != null && typeof own.children === "string"}
      else={
        <BaseMenuItem
          {...rest}
          icon={own.icon}
          style={[isMobileLayout() ? MOBILE_MENU_ROW : null, own.style ?? null]}
        >
          {menuLabel(own.children, own.icon, rest.description)}
        </BaseMenuItem>
      }
    >
      <BaseMenuItem
        {...rest}
        accessibilityLabel={rest.accessibilityLabel ?? (typeof own.children === "string" ? own.children : undefined)}
        style={[isMobileLayout() ? MOBILE_MENU_ROW : null, own.style ?? null]}
      >
        <>
          <If when={own.icon}>
            {(ic) => {
              const glyph = menuItemGlyph({ destructive: rest.destructive });
              return <Icon icon={ic()} size={glyph.size} tint={glyph.tint} class={glyph.class} />;
            }}
          </If>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={menuItemLabel()}>{own.children}</Text>
          </View>
          <Text
            class={menuItemNote({ destructive: rest.destructive }).class}
            style={[menuItemNote({ destructive: rest.destructive }).style, { marginStart: "auto" }]}
          >
            {own.hint}
          </Text>
        </>
      </BaseMenuItem>
    </If>
  );
}

export type SwitchProps = BaseSwitchProps;

/** Keep the white thumb distinct from the default dark theme's on-track. */
export function Switch(props: SwitchProps) {
  const contrastTrack = computed(() =>
    needsDarkDefaultSwitchTrackContrast(activeThemeId() === DEFAULT_THEME_ID, colorScheme() === "dark"),
  );
  return (
    <BaseSwitch
      {...props}
      trackClass={`${contrastTrack() ? "checked:bg-muted-foreground" : ""} ${props.trackClass ?? ""}`.trim()}
    />
  );
}

export type CheckboxProps = BaseCheckboxProps;

/** Guarantees unchecked checkbox borders meet >= 3:1 contrast against surfaces in light and dark modes. */
export function Checkbox(props: CheckboxProps) {
  const [own, rest] = split(props, ["indicatorClass", "indicatorStyle"]);
  const edgeClass = () =>
    rest.invalid
      ? "border-destructive"
      : "border-muted-foreground checked:border-primary indeterminate:border-primary";
  return (
    <BaseCheckbox
      {...rest}
      indicatorClass={`${edgeClass()} ${own.indicatorClass ?? ""}`.trim()}
      indicatorStyle={[{ borderWidth: 1.5 }, own.indicatorStyle ?? null]}
    />
  );
}

export function MenuCheckboxItem(props: MenuCheckboxItemProps) {
  const [own, rest] = split(props, ["style", "children"]);
  return (
    <BaseMenuCheckboxItem
      {...rest}
      style={[isMobileLayout() ? MOBILE_MENU_ROW : null, own.style ?? null]}
    >
      {menuLabel(own.children, rest.icon, rest.description)}
    </BaseMenuCheckboxItem>
  );
}

/**
 * Toggle menu row with the exact same icon column, font size, and row height as `MenuItem`,
 * placing its checkmark on the far right so it aligns seamlessly with sibling icon items.
 */
export function MenuToggleItem(props: {
  readonly icon?: IconNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
  readonly children: string;
}) {
  const labelStyle = () => menuItemLabel();
  const glyph = () => menuItemGlyph();
  return (
    <MenuItem
      disabled={props.disabled}
      accessibilityLabel={props.children}
      accessibilityState={{ checked: props.checked }}
      onSelect={props.onSelect}
    >
      <View class="min-w-0 flex-1 flex-row items-center" style={{ gap: 8 }}>
        <If when={props.icon}>
          {(ic) => (
            <Icon
              icon={ic()}
              size={glyph().size}
              tint={glyph().tint}
              class={glyph().class}
            />
          )}
        </If>
        <Text
          class="min-w-0 flex-1 truncate text-popover-foreground"
          style={[labelStyle(), { flexShrink: 1, minWidth: 0 }]}
        >
          {props.children}
        </Text>
        <If when={props.checked}>
          <View style={{ flexShrink: 0, marginLeft: 8 }}>
            <Icon icon={CheckIcon} size={menuItemSize.icon} tint={token("primary")} />
          </View>
        </If>
      </View>
    </MenuItem>
  );
}

export function MenuSubTrigger(props: MenuSubTriggerProps) {
  const [own, rest] = split(props, ["style"]);
  return (
    <BaseMenuSubTrigger
      {...rest}
      style={[isMobileLayout() ? MOBILE_MENU_ROW : null, own.style ?? null]}
    />
  );
}

export function MenuSeparator(props: MenuSeparatorProps) {
  const [own, rest] = split(props, ["class", "style"]);
  return (
    <BaseMenuSeparator
      {...rest}
      class={`${isMobileLayout() ? "bg-ait-divider/60" : "bg-ait-divider"} ${own.class ?? ""}`.trim()}
      style={[isMobileLayout() ? { marginHorizontal: 8, marginVertical: 4 } : null, own.style ?? null]}
    />
  );
}

/**
 * Reactive wrapper over `shadcn-nsh` `Attachment`: upstream computes `cardSurface()` once in its
 * component body, freezing the mount-time colorScheme hex into `bg-[#...]` / `border-[#...]`.
 * Re-applying semantic `bg-card` and `border-ait-divider` classes ensures dark/light switches
 * repaint the card surface alongside `AttachmentTitle`'s `text-card-foreground`.
 */
export function Attachment(props: AttachmentProps) {
  const [own, rest] = split(props, ["class", "state"]);
  const surfaceClass = () =>
    own.state === "error" ? "bg-card border-destructive" : "bg-card border-ait-divider";
  return (
    <BaseAttachment
      {...rest}
      state={own.state}
      class={`${surfaceClass()} ${own.class ?? ""}`.trim()}
    />
  );
}

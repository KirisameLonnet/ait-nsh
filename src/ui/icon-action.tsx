import { token, View, type ViewProps } from "nsh";

import { isMobileLayout } from "@/theme";

import { Icon, type IconNode } from "shadcn-nsh";

/** The visible size of an icon in a row under content, and the room between two of them. */
const LOOK = {
  mobile: { size: 18, slop: 13, gap: "gap-5" },
  desktop: { size: 16, slop: 6, gap: "gap-3" },
} as const;

const look = () => LOOK[isMobileLayout() ? "mobile" : "desktop"];

/** The gap class of a row of `IconAction`s: 20 between the icons on a phone, 12 on a desktop. */
export const iconActionGap = () => look().gap;

/**
 * An icon button that takes only its icon's room, so the row's visible edge is the content's edge.
 * The touch target (44) and the pointer target (28) are made by `hitSlop`, which lays nothing out.
 * Given to a `MenuTrigger` as its child it is the trigger itself; there `onPress` is left out.
 */
export function IconAction(
  props: Omit<ViewProps, "children"> & { icon: IconNode; label: string; onPress?: () => void },
) {
  return (
    <View
      {...props}
      role="button"
      accessible
      focusable
      accessibilityLabel={props.label}
      hitSlop={look().slop}
      class="group items-center justify-center active:opacity-70"
      style={{ width: look().size, height: look().size }}
    >
      {/* The wash reaches past the icon without taking room. */}
      <View
        style={{ pointerEvents: "none" }}
        class="absolute -inset-1.5 rounded-md group-hover:bg-foreground/6"
      />
      <Icon icon={props.icon} size={look().size} tint={token("muted-foreground")} />
    </View>
  );
}

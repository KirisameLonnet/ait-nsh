// The one toolbar control of the workbench panels: a quiet icon button named by its tooltip.
import { IconButton, type IconSource, tooltipBubble } from "@/ui";

export interface ToolActionProps {
  readonly icon: IconSource;
  readonly label: string;
  /** Shown as chosen (a toggle that is on). */
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
}

export function ToolAction(props: ToolActionProps) {
  return (
    <IconButton
      size="sm"
      variant={props.active ? "secondary" : "ghost"}
      icon={props.icon}
      accessibilityLabel={props.label}
      tooltip={tooltipBubble(props.label)}
      disabled={props.disabled}
      onPress={() => props.onPress?.()}
    />
  );
}

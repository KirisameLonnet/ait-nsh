import { computed, Text, View } from "nsh";

import { tooltipBubble } from "@/ui";

import { buildTaskBoard, tasksNeedingYou } from "./model";
import { useTaskBoardPort } from "./taskboard-port";

/**
 * The task row's one number: root tasks waiting on the user. Neutral on purpose (the board's
 * lanes carry the colors), and nothing at zero.
 */
export function SidebarTaskCount() {
  const port = useTaskBoardPort();
  const count = computed(() => tasksNeedingYou(buildTaskBoard(port.hosts()).roots));
  const label = () => `${count()} ${count() === 1 ? "task needs" : "tasks need"} you`;

  return (
    <If when={count() > 0}>
      <View accessibilityLabel={label()} tooltip={tooltipBubble(label())}>
        <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
          {`${count()}`}
        </Text>
      </View>
    </If>
  );
}

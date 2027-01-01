// Pure builder for the system tray / menu bar usage readout (matches upstream usage-tray.ts).
// Uses `onSelect` (NSH MenuItem contract) so clicks actually fire.

import type { MenuItem, TrayOptions, TrayTitleRun } from "nsh/desktop";

export interface TrayUsageItem {
  readonly serverId: string;
  readonly providerName: string;
  readonly windowLabel: string;
  readonly percent: number;
}

export interface BuildUsageTrayInput {
  readonly pinned: readonly TrayUsageItem[];
  readonly foregroundColor: string;
  readonly warningColor: string;
  readonly destructiveColor: string;
  readonly onOpenUsage: (serverId?: string) => void;
  readonly onRefresh: () => void;
  readonly onOpenApp?: () => void;
  readonly onQuit?: () => void;
}

/** Formats the macOS menu bar title run with alert color thresholds (75% warning, 90% error). */
export function buildUsageTrayOptions(input: BuildUsageTrayInput): TrayOptions {
  const primary = input.pinned[0];
  const titleRuns: TrayTitleRun[] = primary
    ? [
        {
          text: `${Math.round(primary.percent)}%`,
          color:
            primary.percent >= 90
              ? input.destructiveColor
              : primary.percent >= 75
                ? input.warningColor
                : input.foregroundColor,
        },
      ]
    : [];

  const menu: (MenuItem | null)[] = [
    ...input.pinned.map((item): MenuItem => ({
      label: `${item.providerName} · ${item.windowLabel}: ${Math.round(item.percent)}%`,
      onSelect: () => input.onOpenUsage(item.serverId),
    })),
    input.pinned.length > 0 ? { type: "separator" } : null,
    { label: "Refresh Usage", onSelect: input.onRefresh },
    { label: "Open Usage Settings", onSelect: () => input.onOpenUsage(primary?.serverId) },
    input.onOpenApp ? { type: "separator" } : null,
    input.onOpenApp ? { label: "Open Ait", onSelect: input.onOpenApp } : null,
    input.onQuit ? { label: "Quit Ait", onSelect: input.onQuit } : null,
  ];

  return {
    tooltip: primary
      ? `${primary.providerName} · ${primary.windowLabel}`
      : "Ait Usage Monitor",
    title: titleRuns,
    menu,
    onClick: () => input.onOpenUsage(primary?.serverId),
  };
}

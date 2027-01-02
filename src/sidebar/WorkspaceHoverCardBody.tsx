// Rich sidebar workspace hover card body matching original Ait's workspace-hover-card.tsx:
// full title, isolation/role, PR & checks, diff stats (+N -M), host, copyable branch, copyable directory.
// Rendered inside `@/ui` HoverCardContent (unified glass/overlay backdrop surface).

import { cleanup, computed, openUrl, signal, Text, token, View } from "nsh";

import { AitStoreContext, type WorkspaceDescriptor } from "@/contracts";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FolderIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  Icon,
  type IconNode,
  ServerIcon,
} from "@/ui";

import { ISOLATION_TITLES, relativeTime } from "./model";
import { copyText, effectiveLabelIds, effectiveLabels } from "./state";

const LABEL_DOT_CLASS = {
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
} as const;

export function formatCompactLineCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 1000) return String(Math.round(count));
  const scaled = count / 1000;
  return scaled >= 10 ? `${Math.round(scaled)}k` : `${scaled.toFixed(1).replace(/\.0$/, "")}k`;
}

export function workspaceDirectoryLabel(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

function prToneClass(state: NonNullable<WorkspaceDescriptor["pr"]>["state"]): string {
  switch (state) {
    case "merged":
      return "text-primary";
    case "closed":
      return "text-destructive";
    case "draft":
      return "text-muted-foreground";
    default:
      return "text-success";
  }
}

function checksToneClass(
  status: NonNullable<WorkspaceDescriptor["pr"]>["checksStatus"],
): string {
  switch (status) {
    case "passing":
      return "text-success";
    case "failing":
      return "text-destructive";
    case "pending":
      return "text-warning";
    default:
      return "text-muted-foreground";
  }
}

function CopyableHoverRow(props: {
  readonly icon: IconNode;
  readonly value: string;
  readonly copyValue: string;
  readonly copyKind: string;
  readonly testID: string;
}) {
  const hovered = signal(false);
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (timer != null) clearTimeout(timer);
  });

  const handlePress = () => {
    copyText(props.copyValue, props.copyKind);
    copied.set(true);
    if (timer != null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      copied.set(false);
    }, 1800);
  };

  return (
    <View
      testID={props.testID}
      accessible
      role="button"
      accessibilityLabel={`Copy ${props.copyKind}`}
      class="flex-row items-center gap-2 rounded py-0.5 active:opacity-80"
      style={{ cursor: "pointer", minWidth: 0 }}
      onPress={handlePress}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
    >
      <View class="shrink-0 items-center justify-center" style={{ width: 14, height: 14 }}>
        <Icon
          icon={copied() ? CheckIcon : hovered() ? CopyIcon : props.icon}
          size={12}
          tint={copied() || hovered() ? token("foreground") : token("muted-foreground")}
        />
      </View>
      <Text
        class={
          copied() || hovered()
            ? "min-w-0 flex-1 truncate text-xs text-foreground"
            : "min-w-0 flex-1 truncate text-xs text-muted-foreground"
        }
        style={{ fontSize: 12, lineHeight: 16 }}
      >
        {props.value}
      </Text>
    </View>
  );
}

export interface WorkspaceHoverCardBodyProps {
  readonly workspace: WorkspaceDescriptor;
  readonly heading: string;
  readonly now: number;
  readonly readOnlyLabel?: string;
}

export function WorkspaceHoverCardBody(props: WorkspaceHoverCardBodyProps) {
  const store = AitStoreContext();

  const hostName = computed(() => {
    const hosts = store.allHosts?.() ?? store.hosts();
    const match = hosts.find((h) => h.id === props.workspace.serverId);
    return match?.name?.trim() || props.workspace.serverId;
  });

  const diff = computed(() => {
    const stats = props.workspace.diffStats;
    if (!stats || (stats.additions <= 0 && stats.deletions <= 0)) return null;
    return stats;
  });

  const dirLabel = computed(() => workspaceDirectoryLabel(props.workspace.path));

  const labels = computed(() => {
    const ids = new Set(effectiveLabelIds(props.workspace));
    if (ids.size === 0) return [];
    return effectiveLabels(store, props.workspace.serverId).filter((l) => ids.has(l.id));
  });

  const prHovered = signal(false);

  return (
    <View testID="workspace-hover-card-body" class="gap-1.5" style={{ minWidth: 0 }}>
      {/* Full workspace title (wraps naturally, never truncated). */}
      <Text
        testID="hover-card-workspace-name"
        class="text-sm font-medium text-foreground"
        style={{ fontSize: 13, lineHeight: 18 }}
      >
        {props.heading}
      </Text>

      {/* Quiet isolation & read-only context */}
      <Text
        testID="hover-card-workspace-isolation"
        class="text-xs text-muted-foreground/80"
        style={{ fontSize: 11, lineHeight: 15 }}
      >
        {props.readOnlyLabel
          ? `${ISOLATION_TITLES[props.workspace.isolation]} · ${props.readOnlyLabel}`
          : ISOLATION_TITLES[props.workspace.isolation]}
      </Text>

      {/* Pull request link + checks */}
      <If when={props.workspace.pr}>
        {(pr) => (
          <View class="gap-1 pt-0.5" style={{ minWidth: 0 }}>
            <View
              testID="hover-card-workspace-pr"
              accessible
              role="link"
              accessibilityLabel={`Open pull request #${pr().number}`}
              class="flex-row items-center gap-2 rounded py-0.5 active:opacity-80"
              style={{ cursor: "pointer", minWidth: 0 }}
              onPress={() => void openUrl(pr().url)}
              onMouseEnter={() => prHovered.set(true)}
              onMouseLeave={() => prHovered.set(false)}
            >
              <View class="shrink-0 items-center justify-center" style={{ width: 14, height: 14 }}>
                <Icon
                  icon={prHovered() ? ExternalLinkIcon : GitPullRequestIcon}
                  size={12}
                  tint={prHovered() ? token("foreground") : token("muted-foreground")}
                />
              </View>
              <Text
                testID="hover-card-workspace-pr-title"
                class={`min-w-0 flex-1 truncate text-xs ${prToneClass(pr().state)}`}
                style={{ fontSize: 12, lineHeight: 16 }}
              >
                {`#${pr().number} ${pr().title}`}
              </Text>
            </View>
            <If when={Boolean(pr().checksSummary || (pr().checksStatus && pr().checksStatus !== "none"))}>
              <Text
                testID="hover-card-workspace-pr-checks"
                class={`text-xs ${checksToneClass(pr().checksStatus)}`}
                style={{ marginLeft: 22, fontSize: 11, lineHeight: 15 }}
              >
                {pr().checksSummary ?? `Checks ${pr().checksStatus}`}
              </Text>
            </If>
          </View>
        )}
      </If>

      {/* Diff stats (+additions -deletions) */}
      <If when={diff()}>
        {(stats) => (
          <View testID="hover-card-workspace-diff" class="flex-row items-center gap-2 py-0.5">
            <View class="shrink-0 items-center justify-center" style={{ width: 14, height: 14 }}>
              <Icon icon={FileDiffIcon} size={12} tint={token("muted-foreground")} />
            </View>
            <View class="flex-row items-center gap-1.5">
              <Text
                class="text-xs font-medium text-success"
                style={{ fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}
              >
                {`+${formatCompactLineCount(stats().additions)}`}
              </Text>
              <Text
                class="text-xs font-medium text-destructive"
                style={{ fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}
              >
                {`-${formatCompactLineCount(stats().deletions)}`}
              </Text>
            </View>
          </View>
        )}
      </If>

      {/* Host */}
      <If when={Boolean(hostName())}>
        <View testID="hover-card-workspace-host" class="flex-row items-center gap-2 py-0.5" style={{ minWidth: 0 }}>
          <View class="shrink-0 items-center justify-center" style={{ width: 14, height: 14 }}>
            <Icon icon={ServerIcon} size={12} tint={token("muted-foreground")} />
          </View>
          <Text
            class="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            style={{ fontSize: 12, lineHeight: 16 }}
          >
            {hostName()}
          </Text>
        </View>
      </If>

      {/* Branch (click to copy) */}
      <If when={Boolean(props.workspace.branch)}>
        <CopyableHoverRow
          testID="hover-card-workspace-branch"
          icon={GitBranchIcon}
          value={props.workspace.branch ?? ""}
          copyValue={props.workspace.branch ?? ""}
          copyKind="branch name"
        />
      </If>

      {/* Directory (click to copy full path) */}
      <If when={Boolean(dirLabel())}>
        <CopyableHoverRow
          testID="hover-card-workspace-cwd"
          icon={FolderIcon}
          value={dirLabel()}
          copyValue={props.workspace.path}
          copyKind="path"
        />
      </If>

      {/* Assigned labels */}
      <If when={labels().length > 0}>
        <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
          <Each of={labels()} key={(l) => l.id}>
            {(label) => (
              <View class="flex-row items-center gap-1">
                <View class={`size-1.5 rounded-full ${LABEL_DOT_CLASS[label().colorToken]}`} />
                <Text class="text-xs text-muted-foreground" style={{ fontSize: 11, lineHeight: 15 }}>
                  {label().name}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Updated timestamp fallback when there is no diff */}
      <If when={!diff()}>
        <Text class="pt-0.5 text-xs text-muted-foreground/75" style={{ fontSize: 11, lineHeight: 15 }}>
          {relativeTime(props.workspace.updatedAt, props.now)}
        </Text>
      </If>
    </View>
  );
}

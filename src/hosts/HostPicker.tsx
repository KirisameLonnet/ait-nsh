import type { ViewProps } from "nsh";
import { computed, effect, horizontalSizeClass, signal, split, Text, token, View } from "nsh";
import { control } from "shadcn-nsh/theme";

import {
  AitStoreContext,
  type HostConnectionKind,
  type HostConnectionStatus,
  type HostProfile,
  type HostRuntimeSnapshot,
  type HostShareGrant,
  type HostShareScope,
} from "@/contracts";
import {
  Button,
  Command,
  type CommandItem,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectOption,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SpringPress,
  toast,
} from "@/ui";
import { PlusIcon, SettingsIcon } from "@/ui/icons";

import { hostAppearanceStore } from "./appearance";
import { HostColorDot } from "./HostAppearanceBadge";
import { changeDaemonSettings, useLocalDaemon } from "./local-daemon";
import { sharedHostPrefsStore, visibleHosts } from "./shared-prefs";

// ============================================================================
// Host Ordering, Share-Grant Merging & Connection Labels
// ============================================================================

const SHARE_SCOPE_PRIORITY: Record<HostShareScope, number> = {
  node: 4,
  project: 3,
  workspace: 2,
  agent: 1,
};

const CONNECTION_KIND_LABELS: Record<HostConnectionKind, string> = {
  directSocket: "Local",
  directPipe: "Local",
  directTcp: "TCP",
  remoteSsh: "SSH",
  accountRelay: "Relay",
  shared: "Shared",
};

/**
 * Merges duplicate shared host entries by `(center, hostId)` keeping the broadest
 * share scope (`node > project > workspace > agent`) and preserving all grants.
 */
export function mergeSharedHosts(hosts: readonly HostProfile[]): readonly HostProfile[] {
  const result: HostProfile[] = [];
  const sharedByKey = new Map<string, number>();

  for (const host of hosts) {
    const firstGrant = host.shareGrants?.[0];
    if (host.preferredKind !== "shared" || !firstGrant) {
      result.push(host);
      continue;
    }

    const baseHostId = host.id.startsWith("shared:") ? host.id.slice("shared:".length) : host.id;
    const mergeKey = `${firstGrant.center}::${baseHostId}`;
    const existingIdx = sharedByKey.get(mergeKey);
    if (existingIdx === undefined) {
      sharedByKey.set(mergeKey, result.length);
      result.push(host);
      continue;
    }

    const existing = result[existingIdx]!;
    const mergedGrants: HostShareGrant[] = [...(existing.shareGrants ?? [])];
    for (const grant of host.shareGrants ?? []) {
      if (!mergedGrants.some((g) => g.shareId === grant.shareId)) {
        mergedGrants.push(grant);
      }
    }
    mergedGrants.sort((a, b) => SHARE_SCOPE_PRIORITY[b.scope] - SHARE_SCOPE_PRIORITY[a.scope]);

    result[existingIdx] = {
      ...existing,
      shareGrants: mergedGrants,
    };
  }

  return result;
}

/**
 * Orders hosts local-first, then alphabetical by display name.
 */
export function orderHostsLocalFirst(hosts: readonly HostProfile[]): readonly HostProfile[] {
  return [...mergeSharedHosts(hosts)].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Returns the concise connection subtitle shown beneath a host name (`Local`, `Relay`, `host:port`, etc.).
 */
export function hostConnectionSubtitle(
  host: HostProfile,
  snapshot?: HostRuntimeSnapshot,
): string {
  if (host.isLocal) return "Local";

  const activeEp =
    host.endpoints.find((ep) => ep.id === snapshot?.activeEndpointId) ??
    host.endpoints.find((ep) => ep.active) ??
    host.endpoints[0];

  if (activeEp) {
    if (activeEp.kind === "directSocket" || activeEp.kind === "directPipe") {
      return "Local";
    }
    if (activeEp.kind === "accountRelay") {
      return snapshot?.latencyMs != null ? `Relay · ${snapshot.latencyMs}ms` : "Relay";
    }
    if (activeEp.kind === "directTcp" && activeEp.host) {
      const addr = activeEp.port ? `${activeEp.host}:${activeEp.port}` : activeEp.host;
      return activeEp.tls ? `${addr} (TLS)` : addr;
    }
    if (activeEp.kind === "remoteSsh" && activeEp.uri) {
      return activeEp.uri.replace(/^ssh:\/\//, "");
    }
    if (activeEp.label) return activeEp.label;
  }

  if (host.preferredKind === "shared" && host.shareGrants && host.shareGrants.length > 0) {
    const broadest = [...host.shareGrants].sort(
      (a, b) => SHARE_SCOPE_PRIORITY[b.scope] - SHARE_SCOPE_PRIORITY[a.scope],
    )[0]!;
    return `Shared (${broadest.scope})`;
  }

  return CONNECTION_KIND_LABELS[host.preferredKind] ?? "Host";
}

/**
 * How a picker option says the Host is reached right now (the original's
 * `formatActiveConnectionLabel`); nothing while there is no live connection. Standard web ports
 * carry no information, so they are left out of an address.
 */
export function activeConnectionLabel(
  host: HostProfile,
  snapshot?: HostRuntimeSnapshot,
): string | undefined {
  const endpoint = host.endpoints.find((ep) => ep.id === snapshot?.activeEndpointId);
  if (!endpoint) return undefined;
  if (endpoint.kind === "directSocket" || endpoint.kind === "directPipe") return "Local";
  if (endpoint.kind === "accountRelay") return "Relay";
  const address = endpoint.host ? `${endpoint.host}${endpoint.port ? `:${endpoint.port}` : ""}` : undefined;
  return (address ?? endpoint.uri?.replace(/^ssh:\/\//, "") ?? endpoint.label)?.replace(/:(?:443|80)$/, "");
}

// ============================================================================
// HostStatusDot
// ============================================================================

export interface HostStatusDotProps extends ViewProps {
  readonly status?: HostConnectionStatus;
  /** Diameter in points (default 8). */
  readonly size?: number;
}

/**
 * 8pt semantic connection indicator:
 * - green (`bg-success`) for `online`
 * - amber (`bg-warning`) for `connecting`
 * - red (`bg-destructive`) for `offline` | `error`
 * - muted (`bg-muted-foreground`) for `idle`
 */
export function HostStatusDot(props: HostStatusDotProps) {
  const [own, rest] = split(props, ["status", "size", "class", "style"]);

  const toneClass = computed(() => {
    switch (own.status) {
      case "online":
        return "bg-success";
      case "connecting":
        return "bg-warning";
      case "offline":
      case "error":
        return "bg-destructive";
      default:
        return "bg-muted-foreground";
    }
  });

  const diameter = computed(() => own.size ?? 8);

  return (
    <View
      {...rest}
      accessibilityLabel={`Host status: ${own.status ?? "idle"}`}
      class={`shrink-0 rounded-full ${toneClass()} ${own.class ?? ""}`.trim()}
      style={[{ width: diameter(), height: diameter() }, own.style ?? null]}
    />
  );
}

// ============================================================================
// HostPicker & HostFilter
// ============================================================================

const ALL_HOSTS_VALUE = "__all_hosts__";
const ADD_HOST_VALUE = "__add_host__";
const ENABLE_DAEMON_VALUE = "__enable_daemon__";

export interface HostPickerProps extends ViewProps {
  /** Controlled host ID (or `"all"` when `allowAll` is enabled). */
  readonly value?: string | null;
  readonly onValueChange?: (serverId: string) => void;
  /** Includes an `"All hosts"` option at the top. */
  readonly allowAll?: boolean;
  /** Includes `"Add host"` action row inside the picker. */
  readonly allowAdd?: boolean;
  /** Invoked when user chooses `"Add host"`. */
  readonly onAddHost?: () => void;
  /** Shows a trailing gear button jumping directly to Host Settings. */
  readonly showSettingsButton?: boolean;
  /** Says under each Host how it is connected. */
  readonly showActiveConnection?: boolean;
  /** Invoked when user presses the settings gear (defaults to `store.openSettings("host", selectedId)`). */
  readonly onOpenHostSettings?: (serverId: string) => void;
  readonly placeholder?: string;
  readonly size?: "sm" | "md" | "lg";
  readonly disabled?: boolean;
}

export function HostPicker(props: HostPickerProps) {
  const [own, rest] = split(props, [
    "value",
    "onValueChange",
    "allowAll",
    "allowAdd",
    "onAddHost",
    "showSettingsButton",
    "showActiveConnection",
    "onOpenHostSettings",
    "placeholder",
    "size",
    "disabled",
    "class",
  ]);

  const store = AitStoreContext();
  effect(() => {
    void hostAppearanceStore().load();
    void sharedHostPrefsStore().load();
  });
  const orderedHosts = computed(() => orderHostsLocalFirst(visibleHosts(store.hosts())));
  const searchable = computed(() => orderedHosts().length > 10);

  const daemon = useLocalDaemon();
  const offerDaemon = () => own.allowAdd === true && daemon.available() && daemon.settings()?.enabled === false;

  const selectedValue = computed<string | null>(() => {
    const v = own.value !== undefined ? own.value : store.activeServerId();
    if (own.allowAll && (v === "all" || v == null)) return ALL_HOSTS_VALUE;
    return v ?? null;
  });

  const selectedHost = computed(() => {
    const id = selectedValue();
    if (!id || id === ALL_HOSTS_VALUE) return undefined;
    return orderedHosts().find((h) => h.id === id);
  });

  const selectedSnapshot = computed(() => {
    const host = selectedHost();
    return host ? store.hostSnapshot(host.id) : undefined;
  });

  const connectionOf = (value: string) => {
    const host = own.showActiveConnection ? orderedHosts().find((one) => one.id === value) : undefined;
    return host ? activeConnectionLabel(host, store.hostSnapshot(host.id)) : undefined;
  };

  /** The mark ahead of a row's title, one width for all so titles line up. */
  const PickerRowMark = (mark: { readonly value: string }) => (
    <View class="w-4 items-center justify-center">
      {mark.value === ADD_HOST_VALUE ? (
        <Icon icon={PlusIcon} size={16} tint={token("foreground")} />
      ) : orderedHosts().some((host) => host.id === mark.value) ? (
        <HostStatusDot status={store.hostSnapshot(mark.value)?.status} />
      ) : null}
    </View>
  );

  const handleSelect = (nextValue: string | null) => {
    if (!nextValue) return;
    if (nextValue === ADD_HOST_VALUE) {
      own.onAddHost?.();
      return;
    }
    if (nextValue === ENABLE_DAEMON_VALUE) {
      void changeDaemonSettings({ enabled: true }).then(daemon.take, (error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    if (nextValue === ALL_HOSTS_VALUE) {
      own.onValueChange?.("all");
      return;
    }
    own.onValueChange?.(nextValue);
  };

  return (
    <View {...rest} class={`flex-row items-center gap-1.5 ${own.class ?? ""}`.trim()}>
      <View class="min-w-0 flex-1">
        {/* A Select lists rows in the order they were first registered, so a Host added later would
            follow "Add host". A new set of Hosts builds it afresh, in order. */}
        <Each of={[orderedHosts().map((h) => h.id).join(" ")]} key={(ids) => ids}>
          {() => (
            <Select
              value={selectedValue()}
              disabled={own.disabled}
              placeholder={own.placeholder ?? (own.allowAll ? "All hosts" : "Select host")}
              onValueChange={handleSelect}
            >
              <SelectTrigger
                size={own.size ?? "sm"}
                class="w-full"
                leading={
                  <If when={selectedHost()}>
                  {(host) => (
                    <View class="flex-row items-center gap-1.5">
                      <HostColorDot serverId={host().id} size={7} />
                      <HostStatusDot status={selectedSnapshot()?.status} />
                    </View>
                  )}
                  </If>
                }
              >
                <SelectValue
                  placeholder={own.placeholder ?? (own.allowAll ? "All hosts" : "Select host")}
                />
              </SelectTrigger>

              <SelectContent
                searchable={searchable()}
                minWidth={240}
                renderItem={(item) => (
                  // One row height for every entry, with or without a second line.
                  <View
                    class="justify-center"
                    style={{
                      minHeight: control("list").rowHeight[own.showActiveConnection ? "detail" : "title"],
                    }}
                  >
                    <SelectOption
                      item={item}
                      description={connectionOf(item.value)}
                      leading={<PickerRowMark value={item.value} />}
                    />
                  </View>
                )}
              >
                <If when={own.allowAll}>
                  <SelectGroup>
                    <SelectItem value={ALL_HOSTS_VALUE} keywords={["all", "every", "hosts"]}>
                      All hosts
                    </SelectItem>
                  </SelectGroup>
                </If>

                <SelectGroup>
                  <SelectGroupLabel>Hosts</SelectGroupLabel>
                  <Each of={orderedHosts()} key={(h) => h.id}>
                    {(host) => {
                      const snap = computed(() => store.hostSnapshot(host().id));
                      const sub = computed(() => hostConnectionSubtitle(host(), snap()));
                      return (
                        <SelectItem
                          value={host().id}
                          keywords={[host().name, sub(), host().preferredKind]}
                        >
                          {host().name}
                        </SelectItem>
                      );
                    }}
                  </Each>
                </SelectGroup>

                <If when={own.allowAdd}>
                  <SelectGroup>
                    <SelectItem value={ADD_HOST_VALUE} keywords={["add", "new", "connect", "host"]}>
                      Add host
                    </SelectItem>
                    <If when={offerDaemon()}>
                      <SelectItem value={ENABLE_DAEMON_VALUE} keywords={["daemon", "local", "built-in"]}>
                        Enable built-in daemon
                      </SelectItem>
                    </If>
                  </SelectGroup>
                </If>
              </SelectContent>
            </Select>
          )}
        </Each>
      </View>

      <If when={own.showSettingsButton && selectedHost() != null}>
        <SpringPress
          compact
          accessibilityLabel="Open host settings"
          class="h-8 w-8 items-center justify-center rounded-md border border-ait-divider bg-card hover:bg-ait-hover active:bg-ait-hover"
          onPress={() => {
            const targetId = selectedHost()?.id;
            if (!targetId) return;
            if (own.onOpenHostSettings) {
              own.onOpenHostSettings(targetId);
            } else {
              store.openSettings("host", targetId);
            }
          }}
        >
          <Icon icon={SettingsIcon} size={16} tint={token("muted-foreground")} />
        </SpringPress>
      </If>
    </View>
  );
}

export interface HostFilterProps extends ViewProps {
  readonly value: string | "all";
  readonly onValueChange: (serverId: string | "all") => void;
  readonly onAddHost?: () => void;
  readonly size?: "sm" | "md" | "lg";
}

/**
 * Specialized `HostPicker` preset for filtering lists (Workspaces, Schedules, etc.)
 * with `"All hosts"` enabled by default.
 */
export function HostFilter(props: HostFilterProps) {
  const [own, rest] = split(props, ["value", "onValueChange", "onAddHost", "size"]);
  return (
    <HostPicker
      {...rest}
      value={own.value}
      onValueChange={(next) => own.onValueChange(next)}
      allowAll
      allowAdd={own.onAddHost != null}
      onAddHost={own.onAddHost}
      size={own.size ?? "sm"}
    />
  );
}

// ============================================================================
// HostChooserModal
// ============================================================================

export interface HostChooserModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectHost: (serverId: string) => void;
  readonly onRequestAddHost?: () => void;
  readonly title?: string;
  readonly description?: string;
}

/**
 * Command-driven host chooser modal.
 * - If exactly 1 host exists when opened, automatically selects it.
 * - If 0 hosts exist when opened, forwards directly to the add-host flow when provided.
 */
export function HostChooserModal(props: HostChooserModalProps) {
  const store = AitStoreContext();
  effect(() => {
    void hostAppearanceStore().load();
    void sharedHostPrefsStore().load();
  });
  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const orderedHosts = computed(() => orderHostsLocalFirst(visibleHosts(store.hosts())));
  const autoHandledSig = signal(false);

  // Auto-resolve trivial 0/1 host cases without requiring an extra click.
  const checkAutoResolve = computed(() => {
    if (!props.open) {
      if (autoHandledSig()) autoHandledSig.set(false);
      return false;
    }
    const list = orderedHosts();
    if (!autoHandledSig()) {
      if (list.length === 1) {
        autoHandledSig.set(true);
        const only = list[0]!;
        queueMicrotask(() => {
          props.onSelectHost(only.id);
          props.onOpenChange(false);
        });
        return true;
      }
      if (list.length === 0 && props.onRequestAddHost) {
        autoHandledSig.set(true);
        queueMicrotask(() => {
          props.onOpenChange(false);
          props.onRequestAddHost?.();
        });
        return true;
      }
    }
    return false;
  });

  const commandItems = computed<CommandItem[]>(() => {
    const hostItems: CommandItem[] = orderedHosts().map((host) => {
      const snap = store.hostSnapshot(host.id);
      const subtitle = hostConnectionSubtitle(host, snap);
      return {
        id: host.id,
        label: host.name,
        group: host.isLocal ? "Local" : "Remote & Relay",
        keywords: [host.name, subtitle, host.preferredKind, snap?.status ?? "idle"],
        checked: store.activeServerId() === host.id,
      };
    });

    if (props.onRequestAddHost) {
      hostItems.push({
        id: ADD_HOST_VALUE,
        label: "Add host",
        group: "Actions",
        keywords: ["add", "connect", "tcp", "ssh", "relay"],
      });
    }
    return hostItems;
  });

  const handleCommandSelect = (id: string) => {
    if (id === ADD_HOST_VALUE) {
      props.onOpenChange(false);
      props.onRequestAddHost?.();
      return;
    }
    props.onSelectHost(id);
    props.onOpenChange(false);
  };

  const renderBody = () => (
    <View class="gap-3">
      <Command
        items={commandItems()}
        placeholder="Search hosts by name or endpoint…"
        autoFocus={!isCompact()}
        listClass="max-h-72"
        onSelect={handleCommandSelect}
        renderItem={(entry) => {
          if (entry.id === ADD_HOST_VALUE) {
            return (
              <View class="min-h-11 flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2.5">
                  <Icon icon={PlusIcon} size={16} tint={token("foreground")} />
                  <Text class="text-sm font-medium text-foreground">Add host</Text>
                </View>
                <Text class="text-xs text-muted-foreground">TCP / Relay / SSH</Text>
              </View>
            );
          }
          const host = orderedHosts().find((h) => h.id === entry.id);
          const snap = host ? store.hostSnapshot(host.id) : undefined;
          return (
            <View class="min-h-11 flex-row items-center justify-between gap-2">
              <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
                <HostColorDot serverId={entry.id} size={7} />
                <HostStatusDot status={snap?.status} />
                <View class="min-w-0 flex-1">
                  <Text class="truncate text-sm font-medium text-foreground">{entry.label}</Text>
                  <If when={host}>
                    {(h) => (
                      <Text class="truncate text-xs text-muted-foreground">
                        {hostConnectionSubtitle(h(), snap)}
                      </Text>
                    )}
                  </If>
                </View>
              </View>
              <If when={entry.checked}>
                <Text class="text-xs font-medium text-primary">Active</Text>
              </If>
            </View>
          );
        }}
      />
      <If when={orderedHosts().length === 0}>
        <View class="items-center gap-2 py-4">
          <Text class="text-sm text-muted-foreground">No hosts configured yet.</Text>
          <If when={props.onRequestAddHost}>
            <Button
              size="sm"
              onPress={() => {
                props.onOpenChange(false);
                props.onRequestAddHost?.();
              }}
            >
              Add host
            </Button>
          </If>
        </View>
      </If>
    </View>
  );

  return (
    <If when={!checkAutoResolve()}>
      <If
        when={isCompact()}
        else={
          <Dialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
            <DialogContent width={460} scroll={false}>
              <DialogHeader>
                <DialogTitle>{props.title ?? "Choose Host"}</DialogTitle>
                <DialogDescription>
                  {props.description ?? "Select a connected daemon host or add a new endpoint."}
                </DialogDescription>
              </DialogHeader>
              {renderBody()}
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
          <SheetContent side="bottom" detents={["medium", "large"]} scroll={false}>
            <SheetHeader>
              <SheetTitle>{props.title ?? "Choose Host"}</SheetTitle>
              <SheetDescription>
                {props.description ?? "Select a connected daemon host or add a new endpoint."}
              </SheetDescription>
            </SheetHeader>
            <View class="px-4 pb-6">{renderBody()}</View>
          </SheetContent>
        </Sheet>
      </If>
    </If>
  );
}

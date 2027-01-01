// The host settings sections and which page shows each. Every page lives in `./host` or its own file.

import { View } from "nsh";

import { UsageSettingsPage } from "@/usage";

import { HostAccessRulesSettingsPage } from "./host/AccessRulesPage";
import { HostAgentsSettingsPage } from "./host/AgentsPage";
import { HostConnectionsSettingsPage } from "./host/ConnectionsPage";
import { HostMetadataSettingsPage } from "./host/MetadataPage";
import { HostOverviewSettingsPage } from "./host/OverviewPage";
import { HostStorageSettingsPage } from "./host/StoragePage";
import { HostTerminalsSettingsPage } from "./host/TerminalsPage";
import { HostWorkspacesSettingsPage } from "./host/WorkspacesPage";
import { ProjectSettingsSection } from "./ProjectSettingsPage";
import { ProvidersPage } from "./ProvidersPage";

export {
  HostAccessRulesSettingsPage,
  HostAgentsSettingsPage,
  HostConnectionsSettingsPage,
  HostMetadataSettingsPage,
  HostOverviewSettingsPage,
  HostStorageSettingsPage,
  HostTerminalsSettingsPage,
  HostWorkspacesSettingsPage,
};

// ============================================================================
// Host Settings Sections (11 Sections)
// ============================================================================

export type HostSettingsSectionId =
  | "host"
  | "projects"
  | "connections"
  | "access-rules"
  | "agents"
  | "metadata"
  | "workspaces"
  | "storage"
  | "providers"
  | "usage"
  | "terminals";

export interface HostSettingsSectionMeta {
  readonly id: HostSettingsSectionId;
  readonly label: string;
  readonly description: string;
}

export const HOST_SETTINGS_SECTIONS: readonly HostSettingsSectionMeta[] = [
  { id: "host", label: "Overview", description: "Daemon identity, status, lifecycle & logs" },
  { id: "projects", label: "Projects", description: "Tracked repositories, scripts & services" },
  { id: "connections", label: "Connections", description: "Endpoints, latency probes & sharing" },
  { id: "access-rules", label: "Access Rules", description: "Path, command & network boundaries" },
  { id: "agents", label: "Agents", description: "Tools, peers, system prompt, skills & profiles" },
  { id: "metadata", label: "Metadata", description: "Models for branch, commit, PR & title generation" },
  { id: "workspaces", label: "Workspaces", description: "Worktree defaults & auto-archival" },
  { id: "storage", label: "Storage", description: "Disk breakdown & cleanup controls" },
  { id: "providers", label: "Providers", description: "Installed providers, ACP catalog & curated models" },
  { id: "usage", label: "Usage", description: "Quota windows, balances & daily token chart" },
  { id: "terminals", label: "Terminals", description: "Custom terminal profiles & shell presets" },
];

// ============================================================================
// Dispatcher for All 11 Host Sections
// ============================================================================

export function HostSettingsPageRouter(props: {
  readonly serverId: string;
  readonly section: HostSettingsSectionId;
}) {
  return (
    <View class="flex-1">
      <If when={props.section === "host"}>
        <HostOverviewSettingsPage serverId={props.serverId} />
      </If>
      <If when={props.section === "projects"}>
        <ProjectSettingsSection serverId={props.serverId} />
      </If>
      <If when={props.section === "connections"}>
        <HostConnectionsSettingsPage serverId={props.serverId} />
      </If>
      <If when={props.section === "access-rules"}>
        <Each of={[props.serverId]}>
          {(id) => <HostAccessRulesSettingsPage serverId={id()} />}
        </Each>
      </If>
      <If when={props.section === "agents"}>
        <Each of={[props.serverId]}>
          {(id) => <HostAgentsSettingsPage serverId={id()} />}
        </Each>
      </If>
      <If when={props.section === "metadata"}>
        <Each of={[props.serverId]}>
          {(id) => <HostMetadataSettingsPage serverId={id()} />}
        </Each>
      </If>
      <If when={props.section === "workspaces"}>
        <Each of={[props.serverId]}>
          {(id) => <HostWorkspacesSettingsPage serverId={id()} />}
        </Each>
      </If>
      <If when={props.section === "storage"}>
        <Each of={[props.serverId]}>
          {(id) => <HostStorageSettingsPage serverId={id()} />}
        </Each>
      </If>
      <If when={props.section === "providers"}>
        <ProvidersPage serverId={props.serverId} />
      </If>
      <If when={props.section === "usage"}>
        <UsageSettingsPage serverId={props.serverId} />
      </If>
      <If when={props.section === "terminals"}>
        <Each of={[props.serverId]}>
          {(id) => <HostTerminalsSettingsPage serverId={id()} />}
        </Each>
      </If>
    </View>
  );
}

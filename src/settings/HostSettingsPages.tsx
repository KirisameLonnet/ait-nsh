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
    <Each of={[props.serverId]}>
      {(id) => (
        <View class="flex-1">
          <If when={props.section === "host"}>
            <HostOverviewSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "projects"}>
            <ProjectSettingsSection serverId={id()} />
          </If>
          <If when={props.section === "connections"}>
            <HostConnectionsSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "access-rules"}>
            <HostAccessRulesSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "agents"}>
            <HostAgentsSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "metadata"}>
            <HostMetadataSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "workspaces"}>
            <HostWorkspacesSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "storage"}>
            <HostStorageSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "providers"}>
            <ProvidersPage serverId={id()} />
          </If>
          <If when={props.section === "usage"}>
            <UsageSettingsPage serverId={id()} />
          </If>
          <If when={props.section === "terminals"}>
            <HostTerminalsSettingsPage serverId={id()} />
          </If>
        </View>
      )}
    </Each>
  );
}

import { DesktopHost } from "ait-desktop-host";
import type { JSX } from "nsh";
import { cleanup, effect, ErrorBoundary, mount, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  CommandRegistryContext,
  type CommandRegistryPort,
  createCommandRegistry,
  createPanelRegistry,
  DaemonClientContext,
  type DaemonClientPort,
  InteractionContext,
  type InteractionPort,
  type PanelRegistration,
  PanelRegistryContext,
  type PanelRegistryPort,
} from "@/contracts";
import { type BotPort, BotPortContext } from "@/panels/bots";
import {
  DesktopOpenerContext,
  type DesktopOpenerPort,
  type FileDownloadPort,
  FileDownloadPortContext,
  unsupportedDesktopOpener,
} from "@/desktop";
import { type HostSettingsPort, HostSettingsPortContext } from "@/contracts/host-settings";
import { BrowserResidency } from "@/panels/browser/automation";
import { type AgentProfilesPort, AgentProfilesPortContext } from "@/settings/agent-profiles-port";
import { type AgentSkillsPort, AgentSkillsPortContext } from "@/settings/agent-skills-port";
import { type ProvidersPort, ProvidersPortContext } from "@/settings/providers-port";
import { type GitPort, GitPortContext, type PullRequestPort, PullRequestPortContext } from "@/panels/diff";
import { type FileWatchPort, FileWatchPortContext } from "@/panels/files";
import { type WorkspaceSetupPort, WorkspaceSetupPortContext } from "@/panels/setup";
import { type TerminalRenamePort, TerminalRenamePortContext } from "@/panels/terminal";
import { type AgentStatisticsPort, AgentStatisticsPortContext } from "@/usage/agent-statistics-port";
import { projectIconCache } from "@/runtime/project-icon-cache";
import { createRuntime } from "@/runtime/start";
import { type ProjectSettingsPort, ProjectSettingsPortContext } from "@/settings";
import { type SharingPort, SharingPortContext } from "@/sharing";
import { AppShell, registerAllPanels } from "@/shell";
import {
  type ImportSessionPreviewPort,
  ImportSessionPreviewPortContext,
  type ProjectCreatePort,
  ProjectCreatePortContext,
} from "@/sidebar";
import { type AssistantImagePort, AssistantImagePortContext } from "@/stream";
import {
  applyAppearancePreferences,
  BUILTIN_THEME_PRESETS,
  initThemeBus,
  installDisplayScaleMonitor,
} from "@/theme";
import { listInstalledSystemFonts } from "@/settings/system-fonts";
import { ProjectIconLoaderContext } from "@/ui";
import { VoiceControlsContext, type VoiceControlsPort } from "@/voice";

// Synchronously initialize the theme bus before first frame render (zero startup flash).
initThemeBus(BUILTIN_THEME_PRESETS);

export interface AitAppPorts {
  readonly store: AitStorePort;
  readonly daemonClient: DaemonClientPort;
  readonly bots: BotPort;
  readonly hostSettings?: HostSettingsPort;
  readonly agentStatistics?: AgentStatisticsPort;
  readonly agentSkills?: AgentSkillsPort;
  readonly agentProfiles?: AgentProfilesPort;
  readonly providers: ProvidersPort;
  readonly git?: GitPort;
  readonly pr?: PullRequestPort;
  readonly projectCreate?: ProjectCreatePort;
  readonly projectSettings?: ProjectSettingsPort;
  readonly setup?: WorkspaceSetupPort;
  readonly assistantImage?: AssistantImagePort;
  readonly importPreview?: ImportSessionPreviewPort;
  readonly fileWatch?: FileWatchPort;
  readonly terminalRename?: TerminalRenamePort;
  readonly sharing?: SharingPort;
  readonly downloads?: FileDownloadPort;
  readonly opener?: DesktopOpenerPort;
  readonly interaction?: InteractionPort;
  readonly commandRegistry?: CommandRegistryPort;
  readonly panelRegistry?: PanelRegistryPort;
  readonly voiceControls?: VoiceControlsPort;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
  readonly extraRegistrations?: readonly PanelRegistration[];
}

export function createAitAppRoot(ports: AitAppPorts) {
  const { store, daemonClient, bots, agentStatistics, agentSkills, agentProfiles, interaction, providers } = ports;
  const commandRegistry = ports.commandRegistry ?? createCommandRegistry();
  const panelRegistry = ports.panelRegistry ?? createPanelRegistry();
  const projectIconLoader = ports.projectSettings
    ? projectIconCache.createLoader(ports.projectSettings)
    : undefined;

  // Register every shard panel synchronously before first render.
  registerAllPanels(panelRegistry, {
    voice: ports.voiceControls,
    renderMermaidSvg: ports.renderMermaidSvg,
    extraRegistrations: ports.extraRegistrations,
  });

  return function AitAppRoot() {
    let pendingSync = false;
    const syncAppearance = () => {
      const s = store.settings();
      const snapshot = {
        uiFontFamily: s.uiFontFamily,
        monoFontFamily: s.monoFontFamily,
        uiFontSize: s.uiFontSize,
        uiDensity: s.uiDensity,
      };
      if (pendingSync) return;
      pendingSync = true;
      queueMicrotask(() => {
        pendingSync = false;
        applyAppearancePreferences({
          ...snapshot,
          installedFonts: listInstalledSystemFonts(),
        });
      });
    };

    cleanup(installDisplayScaleMonitor(syncAppearance));

    effect(() => {
      store.settings();
      syncAppearance();
    });

    return (
      <ErrorBoundary
        fallback={(error, reset) => (
          <View class="flex-1 items-center justify-center gap-3 bg-background p-6">
            <Text class="text-base font-semibold text-destructive">
              {error instanceof Error ? error.message : String(error)}
            </Text>
            <View
              role="button"
              onPress={reset}
              class="rounded-(--radius) bg-primary px-4 py-2 active:opacity-80"
            >
              <Text class="text-sm font-medium text-primary-foreground">Retry</Text>
            </View>
          </View>
        )}
      >
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={daemonClient}>
            <CommandRegistryContext.Provider value={commandRegistry}>
              <PanelRegistryContext.Provider value={panelRegistry}>
                <BotPortContext.Provider value={bots}>
                  <HostSettingsPortContext.Provider value={ports.hostSettings}>
                    <ProvidersPortContext.Provider value={providers}>
                      <AgentSkillsPortContext.Provider value={agentSkills}>
                        <AgentProfilesPortContext.Provider value={agentProfiles}>
                          <AgentStatisticsPortContext.Provider value={agentStatistics}>
                            <GitPortContext.Provider value={ports.git}>
                              <PullRequestPortContext.Provider value={ports.pr}>
                                <ProjectCreatePortContext.Provider value={ports.projectCreate}>
                                  <ProjectSettingsPortContext.Provider value={ports.projectSettings}>
                                    <ProjectIconLoaderContext.Provider value={projectIconLoader}>
                                      <WorkspaceSetupPortContext.Provider value={ports.setup}>
                                      <AssistantImagePortContext.Provider value={ports.assistantImage}>
                                        <ImportSessionPreviewPortContext.Provider value={ports.importPreview}>
                                          <FileWatchPortContext.Provider value={ports.fileWatch}>
                                            <TerminalRenamePortContext.Provider value={ports.terminalRename}>
                                              <SharingPortContext.Provider value={ports.sharing}>
                                                <FileDownloadPortContext.Provider value={ports.downloads}>
                                                  <DesktopOpenerContext.Provider value={ports.opener ?? unsupportedDesktopOpener}>
                                                    <InteractionContext.Provider value={interaction ?? null}>
                                                      <VoiceControlsContext.Provider value={ports.voiceControls}>
                                                        <View class="flex-1 selection:bg-primary/25">
                                                          <AppShell />
                                                          <BrowserResidency />
                                                        </View>
                                                      </VoiceControlsContext.Provider>
                                                    </InteractionContext.Provider>
                                                  </DesktopOpenerContext.Provider>
                                                </FileDownloadPortContext.Provider>
                                              </SharingPortContext.Provider>
                                            </TerminalRenamePortContext.Provider>
                                          </FileWatchPortContext.Provider>
                                        </ImportSessionPreviewPortContext.Provider>
                                      </AssistantImagePortContext.Provider>
                                      </WorkspaceSetupPortContext.Provider>
                                    </ProjectIconLoaderContext.Provider>
                                  </ProjectSettingsPortContext.Provider>
                                </ProjectCreatePortContext.Provider>
                              </PullRequestPortContext.Provider>
                            </GitPortContext.Provider>
                          </AgentStatisticsPortContext.Provider>
                        </AgentProfilesPortContext.Provider>
                      </AgentSkillsPortContext.Provider>
                    </ProvidersPortContext.Provider>
                  </HostSettingsPortContext.Provider>
                </BotPortContext.Provider>
              </PanelRegistryContext.Provider>
            </CommandRegistryContext.Provider>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      </ErrorBoundary>
    );
  };
}

const runtime = createRuntime();
const DefaultRoot = createAitAppRoot({
  store: runtime.store,
  voiceControls: runtime.voice,
  daemonClient: runtime.daemon,
  bots: runtime.bots,
  hostSettings: runtime.hostSettings,
  agentStatistics: runtime.agentStatistics,
  agentSkills: runtime.agentSkills,
  agentProfiles: runtime.agentProfiles,
  providers: runtime.providers,
  git: runtime.git,
  pr: runtime.pr,
  projectCreate: runtime.projectCreate,
  projectSettings: runtime.projectSettings,
  setup: runtime.setup,
  assistantImage: runtime.assistantImage,
  importPreview: runtime.importPreview,
  fileWatch: runtime.fileWatch,
  terminalRename: runtime.terminalRename,
  sharing: runtime.sharing,
  downloads: runtime.downloads,
  opener: runtime.opener,
  interaction: runtime.interaction,
});

mount(() => {
  runtime.start("0.1.0");
  // Starts the built-in daemon or adopts a running one, and reaches SSH Hosts.
  if (DesktopHost.isSupported() || DesktopHost.supportsSsh()) {
    void DesktopHost.install().catch((error: unknown) => console.error(String(error)));
    cleanup(Application.on("quit", () => DesktopHost.prepareQuit()));
  }
  return <Window id="main">{() => <DefaultRoot />}</Window>;
});

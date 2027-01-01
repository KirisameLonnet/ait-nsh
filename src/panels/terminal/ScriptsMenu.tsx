import { Clipboard, computed, horizontalSizeClass, openUrl, Scroll, signal, Text, View } from "nsh";

import { AitStoreContext, DaemonClientContext, resolvePreferredZone, type WorkspaceScriptDescriptor } from "@/contracts";
import { updateBrowserTab } from "@/panels/browser";
import {
  CopyIcon,
  errorMessage,
  ExternalLinkIcon,
  PlayIcon,
  RestartIcon,
  StopIcon,
  TerminalIcon,
  ToolAction,
} from "@/panels/files";
import {
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  tooltipBubble,
} from "@/ui";


export interface ScriptsMenuProps {
  readonly workspaceId: string;
  /** Viewers may open URLs and output, but not start or stop anything. */
  readonly readOnly: boolean;
  readonly onOpenTerminal: (terminalId: string) => void;
}

type ScriptAction = "start" | "stop" | "restart";

function isActive(status: WorkspaceScriptDescriptor["status"]): boolean {
  return status === "running" || status === "healthy";
}

function dotClass(status: WorkspaceScriptDescriptor["status"]): string {
  if (status === "healthy") return "bg-success";
  if (status === "running") return "bg-info";
  if (status === "error") return "bg-destructive";
  return "bg-muted-foreground/40";
}

function ScriptRow(props: {
  script: WorkspaceScriptDescriptor;
  readOnly: boolean;
  busy: boolean;
  onRun: (action: ScriptAction) => void;
  onOpenUrl: (url: string) => void;
  onOpenTerminal: (terminalId: string) => void;
  onError: (message: string) => void;
}) {
  const detail = () => {
    const script = props.script;
    if (script.exitCode != null && !isActive(script.status)) return `exit ${script.exitCode} · ${script.command}`;
    return script.command;
  };
  return (
    <View class="flex-row items-center gap-2.5 px-1 py-2">
      <View class={`size-1.5 rounded-full ${dotClass(props.script.status)}`} />
      <View class="min-w-0 flex-1">
        <Text class="truncate text-sm text-foreground">{props.script.name}</Text>
        <Text class="truncate text-xs text-muted-foreground">{detail()}</Text>
      </View>
      <If when={props.script.url}>
        {(url) => (
          <View class="flex-row">
            <IconButton
              size="sm"
              icon={ExternalLinkIcon}
              accessibilityLabel={`Open ${props.script.name}`}
              onPress={() => props.onOpenUrl(url())}
            />
            <IconButton
              size="sm"
              icon={CopyIcon}
              accessibilityLabel={`Copy URL of ${props.script.name}`}
              onPress={() => Clipboard.writeText(url()).catch((error) => props.onError(errorMessage(error)))}
            />
          </View>
        )}
      </If>
      <If when={props.script.terminalId}>
        {(terminalId) => (
          <IconButton
            size="sm"
            icon={TerminalIcon}
            accessibilityLabel={`Show output of ${props.script.name}`}
            onPress={() => props.onOpenTerminal(terminalId())}
          />
        )}
      </If>
      <If when={!props.readOnly}>
        <If
          when={isActive(props.script.status)}
          else={
            <IconButton
              size="sm"
              icon={PlayIcon}
              disabled={props.busy}
              accessibilityLabel={`Start ${props.script.name}`}
              onPress={() => props.onRun("start")}
            />
          }
        >
          <View class="flex-row">
            <IconButton
              size="sm"
              icon={RestartIcon}
              disabled={props.busy}
              accessibilityLabel={`Restart ${props.script.name}`}
              onPress={() => props.onRun("restart")}
            />
            <IconButton
              size="sm"
              icon={StopIcon}
              disabled={props.busy}
              accessibilityLabel={`Stop ${props.script.name}`}
              onPress={() => props.onRun("stop")}
            />
          </View>
        </If>
      </If>
    </View>
  );
}

/** Workspace scripts and long-running services: a popover when wide, a sheet when compact. */
export function ScriptsMenu(props: ScriptsMenuProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const scripts = computed(() => store.workspaceScripts(props.workspaceId));
  const running = computed(() => scripts().filter((script) => isActive(script.status)).length);
  const busy = signal<ReadonlySet<string>>(new Set<string>());
  const failure = signal("");
  const sheetOpen = signal(false);

  const run = async (scriptId: string, action: ScriptAction) => {
    failure.set("");
    busy.update((ids) => new Set(ids).add(scriptId));
    try {
      await daemon.runWorkspaceScript(props.workspaceId, scriptId, action);
    } catch (error) {
      failure.set(errorMessage(error));
    } finally {
      busy.update((ids) => new Set([...ids].filter((id) => id !== scriptId)));
    }
  };

  const openServiceLink = (url: string) => {
    if (store.settings().serviceUrlMode === "system") {
      openUrl(url).catch((error) => failure.set(errorMessage(error)));
      return;
    }
    const browserId = `service-${encodeURIComponent(url).slice(0, 64)}`;
    updateBrowserTab(browserId, { url });
    const target = { kind: "browser", browserId } as const;
    const zone = resolvePreferredZone(store.settings(), target) ?? "right";
    sheetOpen.set(false);
    store.openWorkspaceTarget(target, zone);
  };

  const label = () => (running() > 0 ? `Scripts and services, ${running()} running` : "Scripts and services");

  const List = () => (
    <View class="gap-1">
      <Scroll class="max-h-80">
        <Each of={scripts()} key={(script) => script.id}>
          {(script) => (
            <ScriptRow
              script={script()}
              readOnly={props.readOnly}
              busy={busy().has(script().id)}
              onRun={(action) => void run(script().id, action)}
              onOpenUrl={openServiceLink}
              onOpenTerminal={(terminalId) => {
                sheetOpen.set(false);
                props.onOpenTerminal(terminalId);
              }}
              onError={(message) => failure.set(message)}
            />
          )}
        </Each>
      </Scroll>
      <If when={failure()}>
        <Text class="text-xs text-destructive">{failure()}</Text>
      </If>
    </View>
  );

  return (
    <If when={scripts().length > 0}>
      <View class="relative">
        <If
          when={horizontalSizeClass() === "compact"}
          else={
            <Popover>
              <PopoverTrigger
                variant="ghost"
                size="sm"
                icon={PlayIcon}
                accessibilityLabel={label()}
                tooltip={tooltipBubble(label())}
              />
              <PopoverContent width={360} align="end">
                <List />
              </PopoverContent>
            </Popover>
          }
        >
          <View>
            <ToolAction icon={PlayIcon} label={label()} onPress={() => sheetOpen.set(true)} />
            <Sheet open={sheetOpen()} onOpenChange={(open) => sheetOpen.set(open)}>
              <SheetContent side="bottom">
                <SheetHeader>
                  <SheetTitle>Scripts & Services</SheetTitle>
                </SheetHeader>
                <List />
              </SheetContent>
            </Sheet>
          </View>
        </If>
        <If when={running() > 0}>
          <View class="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-success" />
        </If>
      </View>
    </If>
  );
}

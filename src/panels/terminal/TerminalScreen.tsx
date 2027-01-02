// One terminal of the Host in `AitTerminal`, which falls back to NSH's `Terminal` where the GPU
// grid cannot run. Its bytes stay in Rust.

import { AitTheme, type TerminalPalette } from "ait-client-core";
import { AitTerminal, type AitTerminalRef, type TerminalColors } from "ait-heavy-render";
import { cleanup, computed, openUrl, signal, Text, View } from "nsh";

import { AitStoreContext, type WorkspaceTerminals } from "@/contracts";
import { notify } from "@/notifications";
import { activeThemePreset, effectiveMonoFontFamily, resolvedColorScheme } from "@/theme/theme-bus";

/** The terminal colors of the active theme; the renderer's own when it has none. */
function themeColors(): TerminalColors | null {
  const preset = activeThemePreset();
  if (!preset) return null;
  try {
    const theme = AitTheme.parse(JSON.stringify(preset.json));
    const palette: TerminalPalette = resolvedColorScheme() === "dark" ? theme.terminalDark : theme.terminalLight;
    return { ...palette };
  } catch {
    return null;
  }
}

export interface TerminalScreenProps {
  readonly terminals: WorkspaceTerminals;
  readonly terminalId: string;
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly readOnly: boolean;
  readonly onReady: (api: AitTerminalRef) => void;
  /** The next screen is ready before this one goes. */
  readonly onGone: (api: AitTerminalRef | undefined) => void;
  readonly onCtrlUsed: () => void;
  readonly onTitleChange?: (title: string) => void;
}

export function TerminalScreen(props: TerminalScreenProps) {
  const store = AitStoreContext();
  const session = props.terminals.open(props.terminalId);
  // Before the view takes the feed: a second view of a terminal starts empty.
  session.restore();
  const view = signal(session.view());
  let lastPhase = view().phase;
  cleanup(
    session.onChange((next) => {
      view.set(next);
      if (next.phase === "failed" && lastPhase !== "failed") {
        notify({
          id: `terminal-fail:${props.serverId ?? ""}:${props.workspaceId ?? ""}:${props.terminalId}`,
          source: "terminal",
          level: "error",
          title: "Terminal exited abnormally",
          body: next.error?.message ?? "Terminal session became unavailable.",
          scope: {
            serverId: props.serverId,
            workspaceId: props.workspaceId,
            terminalId: props.terminalId,
          },
        });
      }
      lastPhase = next.phase;
    }),
  );
  const colors = computed(themeColors);

  let term: AitTerminalRef | undefined;
  let focused = false;
  // The native view lives as long as anything holds its ref, and it holds the terminal's feed:
  // let go of it here, or the next view of this terminal stays empty.
  cleanup(() => {
    props.onGone(term);
    term = undefined;
  });

  const status = () => {
    const current = view();
    if (current.phase === "restoring") return "Reconnecting…";
    if (current.phase === "exited") return "Process exited";
    if (current.phase === "failed") return current.error?.message ?? "Terminal unavailable";
    return "";
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <If when={status()}>
        <Text class="px-3 py-1 text-xs text-muted-foreground">{status()}</Text>
      </If>
      <View class="min-h-0 flex-1 px-2 py-1">
        <AitTerminal
          ref={(node) => {
            term = node;
            props.onReady(node);
          }}
          feed={view().feed}
          colors={colors()}
          fontFamily={effectiveMonoFontFamily()}
          fontSize={store.settings().codeFontSize}
          scrollback={store.settings().terminalScrollback}
          readOnly={props.readOnly}
          accessibilityLabel="Terminal"
          onResize={({ cols, rows }) => {
            // A viewer must not resize the PTY someone else is typing in.
            if (!props.readOnly) session.resize(cols, rows, true);
            // The first size means the view is on screen and can take the keyboard.
            if (!focused) term?.focus();
            focused = true;
          }}
          onCtrlUsed={props.onCtrlUsed}
          onTitleChange={({ title }) => props.onTitleChange?.(title)}
          onLinkPress={({ url }) => void openUrl(url).catch(() => {})}
        />
      </View>
    </View>
  );
}

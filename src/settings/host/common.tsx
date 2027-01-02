import type { JSX } from "nsh";
import { Text, View } from "nsh";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Switch,
} from "@/ui";

import {
  isNarrow,
  SettingsCard as HostCard,
  SettingsRow,
  settingsCardPadX,
} from "../settings-ui";
import type { HostConfig, Problem } from "./state";

export { HostCard, isNarrow };

/** What the page is about; its title is the settings shell's. */
export function HostSectionHeader(props: { readonly description: string }) {
  return <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>{props.description}</Text>;
}

export function HostRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly wrapDescription?: boolean;
  readonly trailing: JSX.Element;
}) {
  return (
    <SettingsRow
      title={props.title}
      description={props.description}
      tooltip={props.tooltip}
      wrapDescription={props.wrapDescription}
      trailing={props.trailing}
    />
  );
}

export function SwitchRow(props: {
  readonly title: string;
  readonly description: string;
  readonly tooltip?: string;
  readonly wrapDescription?: boolean;
  readonly label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <SettingsRow
      title={props.title}
      description={props.description}
      tooltip={props.tooltip}
      wrapDescription={props.wrapDescription}
      trailing={
        <Switch
          accessibilityLabel={props.label}
          checked={props.checked}
          disabled={props.disabled}
          onCheckedChange={(next) => props.onChange(next)}
        />
      }
    />
  );
}

export function Notice(props: { readonly text: string }) {
  return (
    <HostCard class={`${settingsCardPadX()} py-4`}>
      <Text class="text-xs text-muted-foreground">{props.text}</Text>
    </HostCard>
  );
}

/** A failed read, with a way to read again. */
export function LoadError(props: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <View class={`items-start gap-2 ${settingsCardPadX()}`}>
      <Text class="text-sm text-destructive">{props.message}</Text>
      <Button size="sm" variant="outline" onPress={() => props.onRetry()}>
        Retry
      </Button>
    </View>
  );
}

/** A failed write. One without an answer offers to read the Host again. */
export function WriteProblem(props: { readonly problem: Problem | null; readonly onReload: () => void }) {
  return (
    <If when={props.problem}>
      {(problem) => (
        <View class={`items-start gap-2 ${settingsCardPadX()}`}>
          <Text class="text-sm text-destructive">
            {problem().title}: {problem().message}
          </Text>
          <If when={problem().unknown}>
            <Button size="sm" variant="outline" onPress={() => props.onReload()}>
              Reload
            </Button>
          </If>
        </View>
      )}
    </If>
  );
}

/** Offline, loading and failed states of a page that reads the configuration. */
export function ConfigGate(props: {
  readonly config: HostConfig;
  readonly unavailable: string;
  readonly children: JSX.Element;
}) {
  return (
    <View class="gap-5">
      <If when={!props.config.online()}>
        <Notice text={props.unavailable} />
      </If>
      <If when={props.config.error()}>
        {(message) => <LoadError message={message()} onRetry={() => void props.config.reload()} />}
      </If>
      <If when={props.config.online() && props.config.config() === undefined && props.config.error() == null}>
        <Notice text="Loading…" />
      </If>
      <WriteProblem problem={props.config.writer.problem()} onReload={() => void props.config.reload()} />
      <If when={props.config.online() && props.config.config() !== undefined}>{props.children}</If>
    </View>
  );
}

export function ConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onAction={(id) => {
        if (id === "confirm") props.onConfirm();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction id="confirm" role="destructive">
            {props.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

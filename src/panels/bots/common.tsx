// The small pieces every screen of the panel uses.

import { type JSX, signal, token, View, Text } from "nsh";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  PasswordInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
} from "@/ui";

import { copy } from "./copy";

export function ErrorText(props: { text?: string }) {
  return (
    <If when={props.text}>
      {(text) => (
        <Text class="text-sm text-destructive">
          {text()}
        </Text>
      )}
    </If>
  );
}

export function Hint(props: { text?: string }) {
  return (
    <If when={props.text}>{(text) => <Text class="text-xs text-muted-foreground">{text()}</Text>}</If>
  );
}

export function Loading() {
  return (
    <View class="items-center py-4">
      <Spinner diameter={16} tint={token("muted-foreground")} />
    </View>
  );
}

export function Section(props: { title?: string; children?: JSX.Element }) {
  return (
    <View class="gap-3">
      <If when={props.title}>
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
      </If>
      {props.children}
    </View>
  );
}

export function Buttons(props: { children?: JSX.Element }) {
  return <View class="flex-row flex-wrap items-center gap-2.5">{props.children}</View>;
}

export function Field(props: { label: string; hint?: string; children?: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs font-medium text-muted-foreground">{props.label}</Text>
      {props.children}
      <Hint text={props.hint} />
    </View>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  placeholder?: string;
  disabled?: boolean;
  multiline?: boolean;
  /** Masked: the value is never shown, logged or stored. */
  secret?: boolean;
}) {
  return (
    <Field label={props.label} hint={props.hint}>
      <If when={props.secret}>
        <PasswordInput
          accessibilityLabel={props.label}
          value={props.value}
          disabled={props.disabled}
          placeholder={props.placeholder}
          onValueChange={(value) => props.onChange(value)}
        />
      </If>
      <If when={!props.secret && props.multiline}>
        <Input
          multiline
          accessibilityLabel={props.label}
          value={props.value}
          disabled={props.disabled}
          placeholder={props.placeholder}
          onValueChange={(value) => props.onChange(value)}
        />
      </If>
      <If when={!props.secret && !props.multiline}>
        <Input
          accessibilityLabel={props.label}
          value={props.value}
          disabled={props.disabled}
          placeholder={props.placeholder}
          autoCapitalize="none"
          onValueChange={(value) => props.onChange(value)}
        />
      </If>
    </Field>
  );
}

export interface Option {
  id: string;
  label: string;
}

/** A select whose empty id is a real choice (the provider default). */
export function Choice(props: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (id: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const DEFAULT = "\u0000default";
  return (
    <Field label={props.label}>
      <Select
        value={props.value || DEFAULT}
        disabled={props.disabled}
        onValueChange={(value) => {
          if (value != null) props.onChange(value === DEFAULT ? "" : value);
        }}
      >
        <SelectTrigger accessibilityLabel={props.label}>
          <SelectValue placeholder={props.placeholder ?? copy.select} />
        </SelectTrigger>
        <SelectContent>
          <Each of={props.options} key={(one) => one.id}>
            {(one) => <SelectItem value={one().id || DEFAULT}>{one().label}</SelectItem>}
          </Each>
        </SelectContent>
      </Select>
    </Field>
  );
}

export function Toggle(props: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <View class="flex-row items-center justify-between gap-3 py-1">
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-sm text-foreground">{props.label}</Text>
        <Hint text={props.hint} />
      </View>
      <Switch
        size="sm"
        accessibilityLabel={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(checked) => props.onChange(checked)}
      />
    </View>
  );
}

/** A row of exclusive buttons. */
export function Segments(props: {
  options: readonly Option[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <Buttons>
      <Each of={props.options} key={(one) => one.id}>
        {(one) => (
          <Button
            size="sm"
            variant={props.value === one().id ? "default" : "ghost"}
            disabled={props.disabled}
            onPress={() => props.onChange(one().id)}
          >
            {one().label}
          </Button>
        )}
      </Each>
    </Buttons>
  );
}

export interface Confirmation {
  title: string;
  message: string;
  confirm: string;
  destructive?: boolean;
}

export type Confirm = (ask: Confirmation) => Promise<boolean>;

/** One confirmation dialog for the panel; `confirm` resolves with the answer. */
export function createConfirm() {
  const open = signal<(Confirmation & { done: (yes: boolean) => void }) | null>(null);
  const answer = (yes: boolean) => {
    const asked = open();
    open.set(null);
    asked?.done(yes);
  };
  const confirm: Confirm = (ask) =>
    new Promise((done) => {
      open()?.done(false);
      open.set({ ...ask, done });
    });
  const view = () => (
    <Dialog
      open={open() !== null}
      onOpenChange={(next) => {
        if (!next) answer(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{open()?.title ?? ""}</DialogTitle>
          <DialogDescription>{open()?.message ?? ""}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button size="sm" variant="ghost" accessibilityLabel="Dismiss" onPress={() => answer(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={open()?.destructive ? "destructive" : "default"}
            accessibilityLabel="Confirm"
            onPress={() => answer(true)}
          >
            {open()?.confirm ?? ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { confirm, view };
}

// Dialog to rename a live terminal tab via `terminal.rename.request`.
import { linkedSignal, signal, Text } from "nsh";

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@/ui";

export interface RenameTerminalDialogProps {
  readonly open: boolean;
  readonly initialTitle: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (title: string) => Promise<void>;
}

export function RenameTerminalDialog(props: RenameTerminalDialogProps) {
  const draft = linkedSignal(() => (props.open ? props.initialTitle : ""));
  const pending = signal(false);
  const error = signal<string | null>(null);

  const submit = async () => {
    const trimmed = draft().trim();
    if (!trimmed || pending()) return;
    pending.set(true);
    error.set(null);
    try {
      await props.onSubmit(trimmed);
      props.onOpenChange(false);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(isOpen) => {
        if (!isOpen) error.set(null);
        props.onOpenChange(isOpen);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename terminal</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          maxLength={120}
          accessibilityLabel="Terminal name"
          placeholder="Terminal name"
          value={draft()}
          onValueChange={(value) => draft.set(value)}
          onSubmit={() => void submit()}
        />
        <If when={error()}>
          {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
        </If>
        <DialogFooter>
          <Button variant="ghost" disabled={pending()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!draft().trim() || pending()} pending={pending()} onPress={() => void submit()}>
            Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

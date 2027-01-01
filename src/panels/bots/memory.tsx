// The Bot's saved memory: read, edit and save against the revision it was read at.

import { linkedSignal, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, ErrorText, Hint, Loading, TextField } from "./common";
import { copy } from "./copy";
import { action, isBotConflict, query } from "./query";
import type { BotScope } from "./scope";

export function MemorySection(props: { scope: BotScope; readOnly: boolean; active: boolean; onPaused: () => void }) {
  const memory = query(
    () => props.scope.ws,
    () => props.scope.port.memory(props.scope.ws),
  );
  const save = action();
  const draft = linkedSignal(() => memory.data()?.text ?? "");
  const submit = () =>
    save.run(async () => {
      const current = memory.data();
      if (!current) return;
      const text = draft();
      if (new TextEncoder().encode(text).length > 32 * 1024) throw new Error(copy.memoryTooLong);
      try {
        const revision = await props.scope.port.saveMemory(props.scope.ws, text, current.revision);
        memory.set({ text, revision });
      } catch (error) {
        if (!isBotConflict(error)) throw error;
        // A Bot paused elsewhere refuses updates with the same error as a stale revision.
        const bot = await props.scope.port.get(props.scope.ws);
        if (bot?.state.kind !== "active") {
          props.onPaused();
          throw new Error(copy.resumeToEdit);
        }
        throw new Error(copy.memoryConflict);
      }
    });
  const reload = () => {
    save.reset();
    memory.refetch();
  };
  return (
    <View class="gap-3">
      <If when={memory.loading()}>
        <Loading />
      </If>
      <ErrorText text={memory.error()} />
      <If when={memory.data()}>
        <TextField
          label={copy.memory}
          value={draft()}
          multiline
          disabled={save.pending() || props.readOnly}
          onChange={(value) => draft.set(value)}
        />
        <Hint text={!props.readOnly && !props.active ? copy.resumeToEdit : undefined} />
        <ErrorText text={save.error()} />
        <Buttons>
          <If when={!props.readOnly}>
            <Button
              size="sm"
              disabled={save.pending() || !props.active || draft() === memory.data()?.text}
              onPress={() => void submit()}
            >
              {copy.saveMemory}
            </Button>
          </If>
          <Button size="sm" variant="ghost" disabled={save.pending()} onPress={reload}>
            {copy.reload}
          </Button>
        </Buttons>
      </If>
    </View>
  );
}

// The text field of a composer against its `ComposerPort`: it reports text, selection and IME
// composition, hands the composer's keys to the core and applies what the core changes.
import type { ComposerAction, ComposerKeyName, ComposerView } from "ait-client-core";
import { batch, computed, effect, type InputRef, keymap, linkedSignal, signal, untracked } from "nsh";

import type { ComposerPort } from "@/contracts";

/** The keystrokes of the composer's keys; `mod+enter` is Enter with the primary modifier. */
const KEYS: Record<string, ComposerKeyName> = {
  up: "arrowUp",
  down: "arrowDown",
  enter: "enter",
  "mod+enter": "enter",
  tab: "tab",
  escape: "escape",
};

export function createField(port: () => ComposerPort | null, run: (action: ComposerAction) => void) {
  let input: InputRef | undefined;
  const view = linkedSignal<ComposerView | null>(() => {
    const current = port();
    return current ? untracked(() => current.view()) : null;
  });
  const text = linkedSignal(() => {
    const current = port();
    return current ? untracked(() => current.view().text) : "";
  });
  const selection = linkedSignal(() => {
    port();
    const end = untracked(text).length;
    return { start: end, end };
  });
  const focused = signal(false);
  const composing = signal(false);

  const place = (caret: number) => {
    selection.set({ start: caret, end: caret });
    // The input takes the new value first, then the caret.
    setTimeout(() => input?.setSelection(caret), 0);
  };

  effect(() => {
    const current = port();
    if (!current) return;
    let revision = untracked(() => current.view().textRevision);
    return current.onChange((next) =>
      batch(() => {
        view.set(next);
        // The field is set only when the core, not the user, changed the text.
        if (next.textRevision === revision) return;
        revision = next.textRevision;
        text.set(next.text);
        place(next.text.length);
      }),
    );
  });

  const report = () =>
    untracked(() =>
      port()?.input({
        text: text(),
        selectionStart: selection().start,
        selectionEnd: selection().end,
        composing: composing(),
      }),
    );

  const press = (key: ComposerKeyName, primary = false) => {
    const current = port();
    if (!current) return;
    const action = current.key({ key, shift: false, primary });
    if (action.type !== "edit") return run(action);
    batch(() => {
      const next = current.view();
      view.set(next);
      text.set(next.text);
      place(action.edit.caret);
    });
  };

  const bound = computed(() => {
    if (!focused() || composing()) return "";
    const now = view();
    const list = now?.suggestions;
    const open = (list?.items.length ?? 0) > 0;
    const keys = ["mod+enter"];
    if (open) keys.push("up", "down", "enter", "tab");
    else {
      // An arrow is the composer's only where it walks the history.
      const atStart = selection().start === 0 && selection().end === 0;
      if (now?.recalling || !text() || atStart) keys.push("up");
      if (now?.recalling) keys.push("down");
    }
    // Only the commands a leading `/` opened close on Escape.
    if (list?.trigger === "/") keys.push("escape");
    return keys.join(" ");
  });
  effect(() => {
    const keys = bound();
    if (!keys) return;
    const offs = keys.split(" ").map((stroke) =>
      keymap.bind(stroke, () => press(KEYS[stroke], stroke === "mod+enter"), {
        when: "always",
        repeat: true,
        overFocused: true,
      }),
    );
    return () => offs.forEach((off) => off());
  });

  return {
    view,
    text,
    focused,
    composing,
    press,
    ref: (node: InputRef) => (input = node),
    focus: () => input?.focus(),
    /** Ends an input method's composition, so what it shows is part of the message. */
    commit() {
      input?.commitComposition();
    },
    /** The field's `onChange`. */
    type(value: string) {
      const before = untracked(text);
      if (value === before) return;
      // Where the caret most likely is now; `select` corrects it.
      const end = Math.max(0, Math.min(value.length, untracked(selection).end + value.length - before.length));
      batch(() => {
        text.set(value);
        selection.set({ start: end, end });
      });
      report();
    },
    select(next: { start: number; end: number }) {
      const now = untracked(selection);
      if (now.start === next.start && now.end === next.end) return;
      selection.set({ start: next.start, end: next.end });
      report();
    },
    compose(active: boolean) {
      composing.set(active);
      report();
    },
    highlight: (index: number) => port()?.highlight(index),
    accept(index: number) {
      const current = port();
      if (!current) return;
      const action = current.accept(index);
      input?.focus();
      if (action.type !== "edit") return run(action);
      batch(() => {
        view.set(current.view());
        text.set(current.view().text);
        place(action.edit.caret);
      });
    },
  };
}

export type Field = ReturnType<typeof createField>;

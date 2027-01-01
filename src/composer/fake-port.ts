// A `ComposerPort` for the view's tests: a small stand-in for the core's `ComposerModel`, which
// records what the view asked of it. What the core decides is tested in Rust and end to end.
import type {
  AttachmentInput,
  AttachmentView,
  ComposerAction,
  ComposerInput,
  ComposerKey,
  ComposerView,
  SendBehavior,
  Suggestion,
} from "ait-client-core";

import type { ComposerPort } from "@/contracts";

export interface FakeComposer extends ComposerPort {
  patch(next: Partial<ComposerView>): void;
}

const FILES: Suggestion[] = [
  { kind: "directory", id: "d", path: "src" },
  { kind: "file", id: "f", path: "src/app.ts" },
];
const COMMANDS: Suggestion[] = [
  { kind: "command", id: "r", name: "review", description: "Review changes", argumentHint: "<pr>", source: "host" },
];

export function fakeComposer(record: (line: string) => void, behavior: () => SendBehavior): FakeComposer {
  let view: ComposerView = {
    text: "",
    textRevision: 0,
    suggestions: null,
    attachments: [],
    recalling: false,
    canSubmit: false,
    primary: null,
    sending: false,
    error: null,
  };
  const sent: string[] = [];
  let at = -1;
  let attached = 0;
  const listeners = new Set<(next: ComposerView) => void>();

  const current = (): ComposerView => ({ ...view, primary: behavior() });
  const patch = (next: Partial<ComposerView>) => {
    view = { ...view, ...next };
    const filled = view.text.trim() !== "" || view.attachments.length > 0;
    view.canSubmit = filled && !view.sending && view.attachments.every((one) => one.state === "ready");
    for (const listener of listeners) listener(current());
  };
  const replace = (text: string) =>
    patch({ text, textRevision: view.textRevision + 1, suggestions: null, recalling: false });
  const list = (items: Suggestion[], trigger: "@" | "/", query: string) => ({
    trigger,
    query,
    items,
    index: items.length - 1,
    loading: false,
    error: null,
  });
  const edit = (start: number, text: string): ComposerAction => {
    const end = view.text.length;
    patch({ text: view.text.slice(0, start) + text, suggestions: null });
    return { type: "edit", edit: { start, end, text, caret: start + text.length } };
  };
  const recall = (text: string, recalling: boolean): ComposerAction => {
    const end = view.text.length;
    patch({ text, recalling });
    return { type: "edit", edit: { start: 0, end, text, caret: text.length } };
  };

  const accept = (index: number): ComposerAction => {
    const item = view.suggestions?.items[index];
    if (!item) return { type: "none" };
    record(`accept:${index}`);
    if (item.kind === "command") return edit(0, `/${item.name} `);
    return edit(view.text.lastIndexOf("@"), `"${item.path}"`);
  };

  return {
    view: current,
    patch,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    input(input: ComposerInput) {
      if (input.composing) return record(`composing:${input.text}`);
      record(`input:${input.text}@${input.selectionStart}`);
      const before = input.text.slice(0, input.selectionEnd);
      const file = /@([^\s"]*)$/.exec(before);
      const command = /^\/(\S*)$/.exec(before);
      patch({
        text: input.text,
        recalling: input.text === view.text && view.recalling,
        suggestions: file ? list(FILES, "@", file[1]) : command ? list(COMMANDS, "/", command[1]) : null,
        error: input.text === view.text ? view.error : null,
      });
    },
    key(key: ComposerKey): ComposerAction {
      record(`key:${key.key}${key.primary ? "+primary" : ""}`);
      const open = view.suggestions;
      if (open) {
        const count = open.items.length;
        const move = (by: number): ComposerAction => {
          patch({ suggestions: { ...open, index: (open.index + by + count) % count } });
          return { type: "handled" };
        };
        if (key.key === "arrowUp") return move(-1);
        if (key.key === "arrowDown") return move(1);
        if (key.key === "enter" || key.key === "tab") return accept(open.index);
        if (key.key === "escape") {
          patch({ suggestions: null });
          return { type: "handled" };
        }
      }
      if (key.key === "arrowUp" && sent.length > 0) {
        at = view.recalling ? Math.max(0, at - 1) : sent.length - 1;
        return recall(sent[at], true);
      }
      if (key.key === "arrowDown" && view.recalling) {
        at += 1;
        return recall(sent[at] ?? "", at < sent.length);
      }
      if (key.key !== "enter") return { type: "none" };
      if (view.text.startsWith("/btw ")) {
        const args = view.text.slice(5);
        replace("");
        return { type: "clientCommand", name: "btw", arguments: args };
      }
      if (!view.canSubmit) return { type: "handled" };
      const other = behavior() === "queue" ? "steer" : "queue";
      return { type: "submit", behavior: key.primary ? other : behavior() };
    },
    highlight(index) {
      if (view.suggestions) patch({ suggestions: { ...view.suggestions, index } });
    },
    accept,
    dismissSuggestions: () => patch({ suggestions: null }),
    attach(input: AttachmentInput) {
      attached += 1;
      const id = `core-${attached}`;
      const label = input.kind === "wire" ? input.label : input.name;
      const kind = input.kind === "wire" ? input.attachmentKind : input.kind;
      const state = input.kind === "file" ? "uploading" : "ready";
      record(`attach:${kind}:${label}`);
      const one: AttachmentView = {
        id,
        kind,
        label,
        state,
        error: null,
        progress: state === "uploading" ? 0.5 : null,
      };
      patch({ attachments: [...view.attachments, one] });
      return id;
    },
    detach(id) {
      record(`detach:${id}`);
      patch({ attachments: view.attachments.filter((one) => one.id !== id) });
    },
    retryAttachment: (id) => record(`retry:${id}`),
    setText: (text) => replace(text),
    async submit(choice) {
      const how = choice ?? behavior();
      record(`send:${how}:${view.text}`);
      if (view.attachments.length) record(`with:${view.attachments.map((one) => one.kind).join(",")}`);
      sent.push(view.text);
      at = -1;
      replace("");
      patch({ attachments: [] });
      return { messageId: "m", placement: "started" };
    },
  };
}

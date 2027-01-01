// The terminals of one workspace on its Host: the list, create, kill and the core session.
// Output never passes through here: `AitTerminal` takes it from the session's feed.

import type { TerminalSummary, WorkspaceTerminals } from "../contracts/transport";
import type { Context } from "./context";
import { failure } from "./host";
import { bareId } from "./keys";
import { list, obj, str } from "./wire";

export function toTerminals(payload: unknown): TerminalSummary[] {
  return list(obj(payload).terminals).map((raw) => {
    const one = obj(raw);
    const id = str(one.id) ?? "";
    return { id, name: str(one.name) ?? id, title: str(one.title) };
  });
}

export function workspaceTerminals(context: Context, workspaceId: string): WorkspaceTerminals {
  const place = () => context.workspace(workspaceId);
  const scope = () => {
    const view = place();
    return { cwd: view.directory, workspaceId: bareId(view.key) };
  };
  return {
    watch(listener, onError) {
      return context.host(place().serverId).subscribe("terminal.list.subscribe.request", scope(), (event) => {
        if (event.type === "snapshot") listener(toTerminals(event.result));
        else if (event.type === "update") listener(toTerminals(event.params));
        else if (event.type === "failed") onError(event.error.message);
      });
    },
    async create(profile) {
      const answer = await context.send(place().serverId, "terminal.create.request", {
        ...scope(),
        name: profile?.name,
        command: profile?.shell,
        args: profile?.shell ? [...(profile.args ?? [])] : undefined,
      });
      const id = str(obj(answer.terminal).id);
      if (!id) throw failure("host_rejected", str(answer.error) ?? "The terminal was not created.");
      return id;
    },
    async kill(terminalId) {
      const answer = await context.send(place().serverId, "terminal.kill.request", {
        terminalId: bareId(terminalId),
      });
      if (answer.success === false) throw failure("host_rejected", "The terminal was not closed.");
    },
    open: (terminalId) => context.host(place().serverId).terminal(bareId(terminalId)),
  };
}

// Implementation of `TerminalRenamePort` using `terminal.rename.request`.
import type { TerminalRenamePort } from "../panels/terminal/rename-port";
import { type CorePort, failure, request } from "./host";
import { bareId } from "./keys";
import { str } from "./wire";

export function createTerminalRenamePort(core: CorePort): TerminalRenamePort {
  return {
    async rename(serverId, terminalId, title) {
      const answer = await request(core, serverId, "terminal.rename.request", {
        terminalId: bareId(terminalId),
        title,
      });
      if (answer.success === false) {
        throw failure("host_rejected", str(answer.error) ?? "Failed to rename terminal.");
      }
    },
  };
}

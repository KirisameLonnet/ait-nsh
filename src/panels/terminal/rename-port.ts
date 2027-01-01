// Independent port for renaming a live terminal session (`terminal.rename.request`).
import { context } from "nsh";

export interface TerminalRenamePort {
  rename(serverId: string, terminalId: string, title: string): Promise<void>;
}

export const TerminalRenamePortContext = context<TerminalRenamePort | undefined>(undefined);

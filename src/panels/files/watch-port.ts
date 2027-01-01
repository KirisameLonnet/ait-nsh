// Independent port for subscribing to live file changes on a Host (`fs.file.subscribe.request`).
import { context } from "nsh";

export interface FileWatchPort {
  watchFile(
    serverId: string,
    cwd: string,
    path: string,
    onChange: () => void,
    onDeleted?: () => void,
  ): () => void;
}

export const FileWatchPortContext = context<FileWatchPort | undefined>(undefined);

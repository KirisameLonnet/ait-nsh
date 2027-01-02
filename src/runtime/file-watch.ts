// Implementation of `FileWatchPort` backed by `fs.file.subscribe.request`.
import type { FileWatchPort } from "../panels/files/watch-port";
import type { CorePort } from "./host";
import { obj, str } from "./wire";

export function createFileWatchPort(core: CorePort): FileWatchPort {
  return {
    watchFile(serverId, cwd, path, onChange, onDeleted) {
      let seenSnapshot = false;
      return core.host(serverId).subscribe(
        "fs.file.subscribe.request",
        core.fileTarget(cwd, path),
        (event) => {
          if (event.type === "snapshot") {
            const initial = obj(obj(event.result).initial);
            const status = str(initial.status);
            if (seenSnapshot) {
              if (status === "missing") onDeleted?.();
              else onChange();
            }
            seenSnapshot = true;
            return;
          }
          if (event.type === "update") {
            const version = obj(obj(event.params).version);
            if (str(version.status) === "missing") onDeleted?.();
            else onChange();
          }
        },
      );
    },
  };
}

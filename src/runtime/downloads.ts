// Real `FileDownloadPort` backed by `fs.file.download_token.request` and `host.downloadArtifact`.

import {
  createFileDownloadPortFromDeps,
  type FileDownloadPort,
} from "../desktop/downloads";
import type { CorePort } from "./host";
import { num, obj, str } from "./wire";

export function createFileDownloadPort(core: CorePort): FileDownloadPort {
  return createFileDownloadPortFromDeps({
    async requestDownloadToken(serverId, params) {
      const answer = obj(
        await core.host(serverId).request("fs.file.download_token.request", params, undefined),
      );
      return {
        token: str(answer.token) ?? null,
        fileName: str(answer.fileName) ?? null,
        size: num(answer.size) ?? null,
        error: str(answer.error) ?? null,
      };
    },
    async downloadArtifact(serverId, downloadId, token, fileName, expectedSize, onProgress) {
      const host = core.host(serverId);
      return host.downloadArtifact(downloadId, token, fileName, expectedSize, (progress) => {
        onProgress({ done: progress.done, total: progress.total });
      });
    },
    cancelArtifact(serverId, downloadId) {
      core.host(serverId).cancelDownload(downloadId);
    },
  });
}

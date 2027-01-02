// Implementation of `AssistantImagePort` backed by the core's `HostSession.readFile`.
import type { AssistantImagePort } from "../stream/image-port";
import { type CorePort, failure } from "./host";

/** Maximum raw image byte size fetched from a Host (matches upstream 32 MiB base64 ≈ 24 MiB). */
export const MAX_IMAGE_PREVIEW_BYTES = 24 * 1024 * 1024;

export function createAssistantImagePort(core: CorePort): AssistantImagePort {
  return {
    async readImage(serverId, cwd, path) {
      const file = await core.host(serverId).readFile({
        cwd,
        path,
        mode: "file",
        acceptBinary: true,
        maxBytes: MAX_IMAGE_PREVIEW_BYTES,
      });
      if (file.size > MAX_IMAGE_PREVIEW_BYTES || file.bytes.byteLength > MAX_IMAGE_PREVIEW_BYTES) {
        throw failure("file_too_large", "File is too large to display");
      }
      if (!file.mime.toLowerCase().startsWith("image/")) {
        throw failure("host_rejected", `File is not an image (${file.mime || "unknown type"}).`);
      }
      return {
        bytes: file.bytes,
        mimeType: file.mime,
        modifiedAt: file.modifiedAt,
        size: file.size,
      };
    },
  };
}

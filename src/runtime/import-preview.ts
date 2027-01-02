// Implementation of `ImportSessionPreviewPort` using `provider.sessions.preview.get.request`.
import type {
  ImportPreviewEntry,
  ImportSessionPreviewPort,
} from "../sidebar/import-preview-port";
import { type CorePort, request } from "./host";
import { compact, list, obj, str } from "./wire";

function toToolStatus(raw: string | undefined): "running" | "completed" | "failed" | "canceled" {
  switch (raw) {
    case "running":
      return "running";
    case "failed":
    case "error":
      return "failed";
    case "canceled":
    case "cancelled":
      return "canceled";
    default:
      return "completed";
  }
}

export function toPreviewEntry(raw: unknown): ImportPreviewEntry | null {
  const row = obj(raw);
  const key = str(row.key) ?? "";
  const timestamp = str(row.timestamp) ?? "";
  const item = obj(row.item);
  switch (item.type) {
    case "user_message": {
      const text = str(item.text);
      if (!text) return null;
      return { key, kind: "user", text, timestamp };
    }
    case "assistant_message": {
      const text = str(item.text);
      if (!text) return null;
      return { key, kind: "assistant", text, timestamp };
    }
    case "reasoning": {
      const text = str(item.text);
      if (!text) return null;
      return { key, kind: "reasoning", text, timestamp };
    }
    case "todo": {
      const items = list(item.items)
        .map((rawTodo) => {
          const t = obj(rawTodo);
          const text = str(t.text);
          if (!text) return null;
          return {
            id: str(t.id),
            text,
            completed: t.completed === true || str(t.status) === "completed",
          };
        })
        .filter((t): t is NonNullable<typeof t> => t !== null);
      if (items.length === 0) return null;
      return { key, kind: "todo", items, timestamp };
    }
    case "tool_call": {
      const name = str(item.name) ?? "Tool";
      const summary = str(item.detail) ? undefined : str(obj(item.metadata).summary);
      return {
        key,
        kind: "tool",
        name,
        status: toToolStatus(str(item.status)),
        summary: str(item.summary) ?? summary,
        timestamp,
      };
    }
    case "compaction":
      return { key, kind: "compacted", timestamp };
    case "error": {
      const text = str(item.message);
      if (!text) return null;
      return { key, kind: "notice", text, level: "error", timestamp };
    }
    case "notification": {
      const text = str(item.message);
      if (!text) return null;
      const lvl = str(item.level);
      const level = lvl === "error" || lvl === "warning" ? lvl : "info";
      return { key, kind: "notice", text, level, timestamp };
    }
    default:
      return null;
  }
}

export function createImportSessionPreviewPort(core: CorePort): ImportSessionPreviewPort {
  return {
    canPreview(serverId) {
      const host = core.hosts().find((one) => one.serverId === serverId);
      return Boolean(host && host.status === "online" && host.features.includes("importSessionPreview"));
    },
    async loadPreview(input) {
      const answer = await request(
        core,
        input.serverId,
        "provider.sessions.preview.get.request",
        compact({
          providerId: input.providerId,
          providerHandleId: input.providerHandleId,
          cwd: input.cwd,
          cursor: input.cursor,
          limit: input.limit ?? 20,
        }),
      );
      const entries = list(answer.entries)
        .map(toPreviewEntry)
        .filter((entry): entry is ImportPreviewEntry => entry !== null);
      return {
        providerId: str(answer.providerId) ?? input.providerId,
        providerHandleId: str(answer.providerHandleId) ?? input.providerHandleId,
        cwd: str(answer.cwd) ?? input.cwd,
        title: str(answer.title) ?? null,
        lastActivityAt: str(answer.lastActivityAt) ?? "",
        active: answer.active === true,
        entries,
        olderCursor: str(answer.olderCursor) ?? null,
        hasOlder: answer.hasOlder === true,
      };
    },
  };
}

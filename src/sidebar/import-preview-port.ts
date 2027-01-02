// Independent port for read-only preview of external provider sessions before importing.
import { context } from "nsh";

export interface ImportPreviewTodoItem {
  readonly id?: string;
  readonly text: string;
  readonly completed: boolean;
}

export type ImportPreviewEntry =
  | {
      readonly key: string;
      readonly kind: "user";
      readonly text: string;
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "assistant";
      readonly text: string;
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "reasoning";
      readonly text: string;
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "todo";
      readonly items: readonly ImportPreviewTodoItem[];
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "tool";
      readonly name: string;
      readonly status: "running" | "completed" | "failed" | "canceled";
      readonly summary?: string;
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "compacted";
      readonly timestamp: string;
    }
  | {
      readonly key: string;
      readonly kind: "notice";
      readonly text: string;
      readonly level: "info" | "warning" | "error";
      readonly timestamp: string;
    };

export interface ImportSessionPreviewResult {
  readonly providerId: string;
  readonly providerHandleId: string;
  readonly cwd: string;
  readonly title: string | null;
  readonly lastActivityAt: string;
  readonly active: boolean;
  readonly entries: readonly ImportPreviewEntry[];
  readonly olderCursor: string | null;
  readonly hasOlder: boolean;
}

export interface ImportSessionPreviewRequest {
  readonly serverId: string;
  readonly providerId: string;
  readonly providerHandleId: string;
  readonly cwd: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ImportSessionPreviewPort {
  canPreview(serverId: string): boolean;
  loadPreview(request: ImportSessionPreviewRequest): Promise<ImportSessionPreviewResult>;
}

export const ImportSessionPreviewPortContext = context<ImportSessionPreviewPort | undefined>(
  undefined,
);

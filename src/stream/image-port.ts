// Independent port for securely reading local assistant-reply images from a Host.
import { context } from "nsh";

export interface AssistantImageReadResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly modifiedAt: string;
  readonly size: number;
}

export interface AssistantImagePort {
  readImage(
    serverId: string,
    cwd: string,
    path: string,
  ): Promise<AssistantImageReadResult>;
}

export const AssistantImagePortContext = context<AssistantImagePort | undefined>(undefined);

/**
 * CLI gateway contract.
 *
 * Request and response types for the daemon-hosted CLI gateway. Both the CLI
 * clients and the daemon gateway service import these types, so they live
 * outside the command layer and the daemon layer.
 */
import type { DeliveryAttachedMessage } from '@workspace/backend/src/domain/entities/message-attachments.js';
import type { HandoffTargetDelivery } from '@workspace/backend/src/domain/usecase/message/handoff-target-delivery.js';

/** Prefix of the error the CLI reports when the daemon gateway is unreachable. */
export const CLI_GATEWAY_UNAVAILABLE_MESSAGE =
  'CLI gateway unavailable. Start the Chatroom daemon and retry.';

// ─── Handoff ────────────────────────────────────────────────────────────────

export type HandoffResult = {
  success: boolean;
  error?:
    | {
        message: string;
        code?: string | undefined;
        suggestedTarget?: string | undefined;
        suggestedTargets?: string[] | undefined;
      }
    | undefined;
  supportsNativeIntegration?: boolean | undefined;
  newTaskId?: string | null | undefined;
  /**
   * True when a replayed terminal handoff deleted the freshly uploaded files
   * instead of binding them. The CLI warns because the files were never
   * delivered to the user.
   */
  attachmentsDiscarded?: boolean | undefined;
  /** Additive delivery snapshot returned when the caller requests it. */
  targetDelivery?: HandoffTargetDelivery | undefined;
};

export interface HandoffGatewayOps {
  handoff(args: {
    sessionId: string;
    chatroomId: string;
    senderRole: string;
    content: string;
    targetRole: string;
    /** Bound attachment ids, in the order the files were supplied. */
    attachedFileIds?: string[] | undefined;
    /** Version-pinned artifact ids the handoff references, in the order supplied. */
    attachedArtifactIds?: string[] | undefined;
  }): Promise<HandoffResult>;
}

// ─── Task read ──────────────────────────────────────────────────────────────

/** One `cli.taskRead` request from the CLI. */
export interface CliTaskReadRequest {
  sessionId: string;
  chatroomId: string;
  role: string;
  taskId: string;
}

/** Task view one `cli.taskRead` response carries. */
export interface CliTaskReadResult {
  taskId: string;
  status: string;
  content: string;
  attachedBacklogItems?:
    | {
        id: string;
        content: string;
        status: string;
      }[]
    | undefined;
  attachedSnippets?:
    | {
        reference: string;
        fileSource: string;
        selectedContent: string;
      }[]
    | undefined;
  attachedTasks?:
    | {
        _id: string;
        content: string;
        status: string;
      }[]
    | undefined;
  attachedMessages?: DeliveryAttachedMessage[] | undefined;
}

export interface TaskReadGatewayOps {
  taskRead(args: CliTaskReadRequest): Promise<CliTaskReadResult>;
}

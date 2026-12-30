/**
 * CLI gateway contract.
 *
 * Request and response types for the daemon-hosted CLI gateway. Both the CLI
 * clients and the daemon gateway service import these types, so they live
 * outside the command layer and the daemon layer. Each type derives from its
 * Zod schema, so the wire check and the static type cannot disagree.
 */
import type { HandoffTargetDelivery } from '@workspace/backend/src/domain/usecase/message/handoff-target-delivery.js';
import { z } from 'zod';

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
  /** Task ids the daemon completed locally for the sender role. */
  completedTaskIds?: readonly string[] | undefined;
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

/** Task status a read can return. */
export const taskReadStatusSchema = z.enum(['pending', 'acknowledged', 'in_progress']);
export type TaskReadStatus = z.infer<typeof taskReadStatusSchema>;

/** One `cli.taskRead` request from the CLI. */
export const cliTaskReadRequestSchema = z.object({
  sessionId: z.string().min(1),
  chatroomId: z.string().min(1),
  role: z.string().min(1),
  taskId: z.string().min(1),
});
export type CliTaskReadRequest = z.infer<typeof cliTaskReadRequestSchema>;

/**
 * Task view one `cli.taskRead` response carries. Unknown keys are stripped at
 * the boundary, so the inner code sees only the parsed contract.
 */
export const cliTaskReadResultSchema = z.object({
  taskId: z.string(),
  status: taskReadStatusSchema,
  content: z.string(),
  attachedBacklogItems: z
    .array(z.object({ id: z.string(), content: z.string(), status: z.string() }))
    .optional(),
  attachedSnippets: z
    .array(z.object({ reference: z.string(), fileSource: z.string(), selectedContent: z.string() }))
    .optional(),
  attachedCodesketches: z
    .array(
      z.object({
        name: z.string(),
        files: z.array(z.object({ path: z.string(), content: z.string() })),
      })
    )
    .optional(),
  attachedTasks: z
    .array(z.object({ _id: z.string(), content: z.string(), status: z.string() }))
    .optional(),
  attachedMessages: z
    .array(
      z.object({
        _id: z.string(),
        content: z.string(),
        senderRole: z.string(),
        /** Null means no preceding marker; absent means an older payload. */
        sessionId: z.string().nullable().optional(),
      })
    )
    .optional(),
});
export type CliTaskReadResult = z.infer<typeof cliTaskReadResultSchema>;

/** Parse one `cli.taskRead` result, or throw one clear boundary error. */
export function parseCliTaskReadResult(raw: unknown): CliTaskReadResult {
  const parsed = cliTaskReadResultSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'result'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid cli.taskRead result: ${issues}`);
}

export interface TaskReadGatewayOps {
  taskRead(args: CliTaskReadRequest): Promise<CliTaskReadResult>;
}

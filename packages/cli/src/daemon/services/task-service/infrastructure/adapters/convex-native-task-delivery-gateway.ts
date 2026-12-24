// fallow-ignore-file complexity

import { NATIVE_WAITING_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import type { SessionId } from 'convex-helpers/server/sessions';
import { z } from 'zod';

import { api, type Id } from '../../../../../api.js';
import { createPromptRecordWriter } from '../../../../../infrastructure/convex/prompt-record-writer.js';
import {
  parseActiveTaskFeed,
  parseAssignedTaskView,
} from '../../../../../infrastructure/mappers/map-assigned-task-view.js';
import {
  TASK_PROJECTION_APPLY_RESULTS,
  type TaskProjectionApplyResult,
} from '../../../../domain/entities/task-projection.js';
import type {
  NativeDeliveryPromptRecordHint,
  NativeTaskDeliveryGateway,
  PromoteNextTaskResult,
  TaskPresence,
} from '../../service/ports/native-task-delivery.js';

/** Wire contract for one `daemon.taskStatus.getTaskPresence` response. */
const taskPresenceSchema = z.object({ exists: z.boolean() }) satisfies z.ZodType<TaskPresence>;

/** Wire contract for one `daemon.taskProjection.apply` response. */
const taskProjectionApplySchema = z.object({
  results: z.array(z.enum(TASK_PROJECTION_APPLY_RESULTS)),
}) satisfies z.ZodType<{ results: readonly TaskProjectionApplyResult[] }>;

/** Wire contract for one `tasks.promoteNextTaskForDaemon` response. */
const promoteNextTaskResultSchema = z.object({
  promoted: z.boolean(),
  reason: z.string(),
  taskId: z.string().nullable(),
}) satisfies z.ZodType<PromoteNextTaskResult>;

type Backend = {
  mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

export function createConvexNativeTaskDeliveryGateway(backend: Backend): NativeTaskDeliveryGateway {
  return {
    recordDeliveryFailure: async ({ sessionId, machineId, taskId, reason }) => {
      const result = await backend.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
        sessionId,
        machineId,
        taskId: taskId as Id<'chatroom_tasks'>,
        reason,
      });
      return Boolean((result as { recorded?: boolean }).recorded);
    },
    clearDeliveryFailure: async ({ sessionId, machineId, taskId, expectedReason }) => {
      const result = await backend.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
        sessionId,
        machineId,
        taskId: taskId as Id<'chatroom_tasks'>,
        ...(expectedReason ? { expectedReason } : {}),
      });
      return Boolean((result as { cleared?: boolean }).cleared);
    },
    recordSyncFailure: async ({
      sessionId,
      machineId,
      taskId,
      failure,
      revision,
      daemonStatus,
    }) => {
      const result = await backend.mutation(api.daemon.taskStatus.recordSyncFailure, {
        sessionId,
        machineId,
        taskId: taskId as Id<'chatroom_tasks'>,
        failure,
        revision,
        daemonStatus,
      });
      return Boolean((result as { recorded?: boolean }).recorded);
    },
    clearSyncFailure: async ({
      sessionId,
      machineId,
      taskId,
      expectedReason,
      expectedFirstFailureAt,
    }) => {
      const result = await backend.mutation(api.daemon.taskStatus.clearSyncFailure, {
        sessionId,
        machineId,
        taskId: taskId as Id<'chatroom_tasks'>,
        ...(expectedReason === undefined ? {} : { expectedReason }),
        ...(expectedFirstFailureAt === undefined ? {} : { expectedFirstFailureAt }),
      });
      return Boolean((result as { cleared?: boolean }).cleared);
    },
    listActiveTaskStatuses: async ({ sessionId, machineId, chatroomId, role }) => {
      const rows = await backend.query(api.daemon.taskStatus.listActive, {
        sessionId,
        machineId,
        ...(chatroomId === undefined ? {} : { chatroomId }),
        ...(role === undefined ? {} : { role }),
      });
      return parseActiveTaskFeed(rows);
    },
    getTaskPresence: async ({ sessionId, machineId, taskId }) => {
      const raw = await backend.query(api.daemon.taskStatus.getTaskPresence, {
        sessionId,
        machineId,
        taskId: taskId as Id<'chatroom_tasks'>,
      });
      const parsed = taskPresenceSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Invalid daemon.taskStatus.getTaskPresence payload: ${z.prettifyError(parsed.error)}`
        );
      }
      return parsed.data;
    },
    applyTaskProjection: async (args) => {
      const raw = await backend.mutation(api.daemon.taskProjection.apply, {
        sessionId: args.sessionId,
        machineId: args.machineId,
        facts: args.facts.map((fact) => ({
          ...fact,
          // The daemon keeps ids as plain strings; the wire arg brands task ids.
          taskId: fact.taskId as Id<'chatroom_tasks'>,
        })),
      });
      const parsed = taskProjectionApplySchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Invalid daemon.taskProjection.apply payload: ${z.prettifyError(parsed.error)}`
        );
      }
      // One result per fact: a short or long list is a protocol error, so a
      // fact is never acknowledged from a mismatched batch.
      if (parsed.data.results.length !== args.facts.length) {
        throw new Error(
          `Invalid daemon.taskProjection.apply payload: expected ${args.facts.length} results, got ${parsed.data.results.length}`
        );
      }
      return parsed.data.results;
    },
    loadDeliveryPrompt: (args) =>
      backend.query(api.messages.getTaskDeliveryPrompt, args) as Promise<{
        fullCliOutput: string;
        promptRecord?: NativeDeliveryPromptRecordHint | undefined;
      }>,
    recordReceipt: async (args) => {
      await backend.mutation(api.taskDeliveryReceipts.record, {
        ...args,
        deliveryKind: 'native_inject',
      });
    },
    /**
     * Separate confirmation call, after the existing receipt. The shared writer owns the
     * attempt UUID, the observed time and the detach policy; a failure here is invisible to
     * the delivery (prd R7).
     */
    writeDeliveredPromptObservation: (args) => {
      try {
        createPromptRecordWriter({
          port: backend,
          sessionId: args.sessionId as SessionId,
          chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
          role: args.role,
          now: () => args.observedAt,
        })
          .observeDeliveredPrompt({
            messageId: args.messageId as Id<'chatroom_messages'>,
            taskId: args.taskId as Id<'chatroom_tasks'>,
            deliveryKind: args.deliveryKind,
            ...(args.text !== undefined ? { text: args.text } : {}),
            ...(args.harness !== undefined ? { harness: args.harness } : {}),
            ...(args.systemKey !== undefined ? { systemKey: args.systemKey } : {}),
          })
          .detach();
      } catch {
        // Passive capture (prd R7).
      }
    },
    markReceiptStarted: async (args) =>
      (await backend.mutation(api.taskDeliveryReceipts.markStarted, args)) as { marked: boolean },
    joinWaitingParticipant: async (args) => {
      await backend.mutation(api.participants.join, {
        ...args,
        action: NATIVE_WAITING_ACTION,
      });
    },
    recordSessionAugmentation: async (args) => {
      await backend.mutation(api.daemon.agentEvents.sessionAugmented, args);
    },
    loadAssignedTaskForAction: async (args) => {
      const row = await backend.query(api.machines.getAssignedTaskForAction, {
        sessionId: args.sessionId,
        machineId: args.machineId,
        taskId: args.taskId as Id<'chatroom_tasks'>,
        role: args.role,
      });
      if (!row) return null;
      return parseAssignedTaskView(row);
    },
    promoteNextTask: async (args) => {
      const raw = await backend.mutation(api.tasks.promoteNextTaskForDaemon, {
        sessionId: args.sessionId,
        machineId: args.machineId,
        chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
      });
      const parsed = promoteNextTaskResultSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Invalid tasks.promoteNextTaskForDaemon payload: ${z.prettifyError(parsed.error)}`
        );
      }
      return parsed.data;
    },
  };
}

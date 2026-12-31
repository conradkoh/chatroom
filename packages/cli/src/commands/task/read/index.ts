/**
 * Read a task — optional recovery for backlog/context not shown in delivery.
 *
 * A role with a machine placement is daemon-owned: the CLI asks the daemon CLI
 * gateway (`cli.taskRead`), which reads the task view, starts the task locally,
 * and projects `in_progress` with `startedAt`. A custom role without a
 * placement keeps the direct backend `readTask` transition.
 *
 * Harness stdout tokens normally mark acknowledged tasks in_progress via
 * participants.recordHarnessActivity. Use this command when you need full
 * task/backlog details outside the get-next-task or native injection output.
 */

import type { FunctionReturnType } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import { Effect } from 'effect';

import type { TaskReadDeps } from './deps.js';
import { renderTaskPrompt } from './render.js';
import { api } from '../../../api.js';
import type { Id } from '../../../api.js';
import { getSessionId, getOtherSessionUrls } from '../../../infrastructure/auth/storage.js';
import type {
  CliTaskReadResult,
  TaskReadGatewayOps,
} from '../../../infrastructure/cli-gateway/contract.js';
import { createLocalTaskGateway } from '../../../infrastructure/cli-gateway/local-task-gateway.js';
import { getConvexClient, getConvexUrl } from '../../../infrastructure/convex/client.js';
import type {
  BackendServiceShape,
  SessionService,
} from '../../../infrastructure/services/index.js';
import {
  BackendService,
  commandServicesLayerFromDeps,
  requireSessionIdEffect,
  TaskReadGatewayService,
  validateChatroomIdEffect,
} from '../../../infrastructure/services/index.js';
import { AUTH_LOGIN_HINT } from '../../../utils/cli-command-formatting.js';
import { LocalDaemonServerError } from '../../diagnostics/local-daemon.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { TaskReadDeps } from './deps.js';

// ─── Types ─────────────────────────────────────────────────────────────────

export interface TaskReadOptions {
  role: string;
  taskId: string;
  /** Invocation the emitted examples name (default `chatroom`). */
  cli?: string | undefined;
}

// ─── Domain errors ─────────────────────────────────────────────────────────

export type TaskReadError =
  | { readonly _tag: 'NotAuthenticated'; readonly convexUrl: string; readonly otherUrls: string[] }
  | { readonly _tag: 'InvalidChatroomId'; readonly id: string }
  | { readonly _tag: 'InvalidTaskId'; readonly id: string }
  | { readonly _tag: 'MutationFailed'; readonly cause: Error }
  | { readonly _tag: 'GatewayFailed'; readonly cause: Error };

// ─── Default Deps Factory ──────────────────────────────────────────────────

async function createDefaultDeps(): Promise<TaskReadDeps> {
  const client = await getConvexClient();
  return {
    backend: {
      mutation: (endpoint, args) => client.mutation(endpoint, args),
      query: (endpoint, args) => client.query(endpoint, args),
    },
    session: {
      getSessionId,
      getConvexUrl,
      getOtherSessionUrls,
    },
    gateway: createLocalTaskGateway(),
  };
}

// ─── Effect Programs ───────────────────────────────────────────────────────

function validateTaskId(taskId: string): Effect.Effect<void, TaskReadError> {
  if (!taskId || typeof taskId !== 'string' || taskId.length < 20 || taskId.length > 40) {
    return Effect.fail<TaskReadError>({ _tag: 'InvalidTaskId', id: taskId });
  }
  return Effect.void;
}

type TaskReadMutationResult = FunctionReturnType<typeof api.tasks.readTask>;

/** Maps one gateway transport failure onto a typed task-read error. */
function toGatewayFailure(cause: unknown): TaskReadError {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  // A daemon-side rejection (task not found, wrong role) keeps its server message.
  if (error instanceof LocalDaemonServerError) return { _tag: 'MutationFailed', cause: error };
  return { _tag: 'GatewayFailed', cause: error };
}

/** True when the role's latest launch request routes it to a daemon machine. */
function isDaemonPlacedRole(
  backend: BackendServiceShape,
  args: { sessionId: SessionId; chatroomId: string; role: string }
): Effect.Effect<boolean, TaskReadError> {
  type LastLaunchRequest = FunctionReturnType<typeof api.agents.getLastSentLaunchRequest>;
  return backend
    .query<LastLaunchRequest>(api.agents.getLastSentLaunchRequest, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
      role: args.role,
    })
    .pipe(
      Effect.map((request) => request?.agentType === 'remote'),
      Effect.mapError((cause): TaskReadError => ({ _tag: 'MutationFailed', cause }))
    );
}

/**
 * Reads the task view. A placed role goes through the daemon CLI gateway and
 * reports the explicit gateway-unavailable error when the daemon is offline; a
 * custom role keeps the direct backend transition.
 */
function readTaskView(args: {
  backend: BackendServiceShape;
  gateway: TaskReadGatewayOps;
  sessionId: SessionId;
  chatroomId: string;
  role: string;
  taskId: string;
}): Effect.Effect<CliTaskReadResult, TaskReadError> {
  return Effect.gen(function* () {
    const placed = yield* isDaemonPlacedRole(args.backend, args);
    if (placed) {
      return yield* Effect.tryPromise({
        try: () =>
          args.gateway.taskRead({
            sessionId: args.sessionId as string,
            chatroomId: args.chatroomId,
            role: args.role,
            taskId: args.taskId,
          }),
        catch: toGatewayFailure,
      });
    }
    return yield* args.backend
      .mutation<TaskReadMutationResult>(api.tasks.readTask, {
        sessionId: args.sessionId,
        chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
        role: args.role,
        taskId: args.taskId as Id<'chatroom_tasks'>,
      })
      .pipe(Effect.mapError((cause): TaskReadError => ({ _tag: 'MutationFailed', cause })));
  });
}

// fallow-ignore-next-line complexity
function buildTaskPromptFromReadResult(
  result: CliTaskReadResult,
  chatroomId: string,
  role: string,
  cli: string
) {
  return renderTaskPrompt({
    taskId: result.taskId,
    status: result.status,
    content: result.content,
    chatroomId,
    role,
    cli,
    attachedBacklogItems: Array.isArray(result.attachedBacklogItems)
      ? result.attachedBacklogItems.map((item) => ({
          _id: item.id,
          content: item.content,
          status: item.status,
        }))
      : undefined,
    attachedSnippets: Array.isArray(result.attachedSnippets) ? result.attachedSnippets : undefined,
    attachedCodesketches: Array.isArray(result.attachedCodesketches)
      ? result.attachedCodesketches
      : undefined,
    attachedTasks: Array.isArray(result.attachedTasks) ? result.attachedTasks : undefined,
    attachedMessages: Array.isArray(result.attachedMessages) ? result.attachedMessages : undefined,
  });
}

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * All errors are typed; caller decides how to handle them.
 */
// fallow-ignore-next-line unused-export
export const taskReadEffect = (
  chatroomId: string,
  options: TaskReadOptions
): Effect.Effect<void, TaskReadError, BackendService | SessionService | TaskReadGatewayService> =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const gateway = yield* TaskReadGatewayService;
    const { role, taskId } = options;

    const sessionId = yield* requireSessionIdEffect((a) => ({
      _tag: 'NotAuthenticated' as const,
      convexUrl: a.convexUrl,
      otherUrls: a.otherUrls,
    }));
    yield* validateChatroomIdEffect(chatroomId, (id) => ({
      _tag: 'InvalidChatroomId' as const,
      id,
    }));
    yield* validateTaskId(taskId);

    const result = yield* readTaskView({
      backend,
      gateway,
      sessionId,
      chatroomId,
      role,
      taskId,
    });

    yield* Effect.sync(() => {
      const printChatroom = buildTaskPromptFromReadResult(
        result,
        chatroomId,
        role,
        options.cli ?? 'chatroom'
      );
      console.log(printChatroom);
    });
  });

// ─── Error Handlers ────────────────────────────────────────────────────────

/**
 * Maps typed errors to console.error + process.exit(1) effects.
 * This is the ONLY place process.exit is called in the Effect pipeline.
 */
function handleTaskReadError(err: TaskReadError): Effect.Effect<void> {
  return Effect.sync(() => {
    const handler = taskReadErrorHandlers[err._tag];
    if (handler) handler(err);
  });
}

const taskReadErrorHandlers: Record<string, (err: TaskReadError) => void> = {
  NotAuthenticated: (err) => {
    const e = err as Extract<TaskReadError, { _tag: 'NotAuthenticated' }>;
    console.error(`❌ Not authenticated for: ${e.convexUrl}`);
    if (e.otherUrls.length > 0) {
      console.error(`\n💡 You have sessions for other environments:`);
      for (const url of e.otherUrls) {
        console.error(`   • ${url}`);
      }
      console.error(`\n   To use a different environment, set CHATROOM_CONVEX_URL:`);
      console.error(`   CHATROOM_CONVEX_URL=${e.otherUrls[0]} chatroom task read ...`);
      console.error(`\n   Or to authenticate for the current environment:`);
    }
    console.error(`   ${AUTH_LOGIN_HINT}`);
    process.exit(1);
  },
  InvalidChatroomId: (err) => {
    const e = err as Extract<TaskReadError, { _tag: 'InvalidChatroomId' }>;
    console.error(
      `❌ Invalid chatroom ID format: ID must be 20-40 characters (got ${e.id?.length || 0})`
    );
    process.exit(1);
  },
  InvalidTaskId: (err) => {
    const e = err as Extract<TaskReadError, { _tag: 'InvalidTaskId' }>;
    console.error(
      `❌ Invalid task ID format: ID must be 20-40 characters (got ${e.id?.length || 0})`
    );
    process.exit(1);
  },
  MutationFailed: (err) => {
    const e = err as Extract<TaskReadError, { _tag: 'MutationFailed' }>;
    console.error(`❌ Failed to read task`);
    console.error(`   Error: ${e.cause.message}`);
    if (e.cause.message.includes('not found')) {
      console.error(`\n   Verify the task ID is correct and you have access to this chatroom.`);
    } else if (e.cause.message.includes('assigned to')) {
      console.error(`\n   This task is not assigned to your role. Use the correct --role flag.`);
    } else if (e.cause.message.includes('acknowledged')) {
      console.error(`\n   Tasks must be in 'acknowledged' status to be read.`);
      console.error(`   If this task is already in_progress, this might be a recovery situation.`);
    }
    process.exit(1);
  },
  GatewayFailed: (err) => {
    const e = err as Extract<TaskReadError, { _tag: 'GatewayFailed' }>;
    console.error(`❌ Failed to read task through the CLI gateway`);
    console.error(`   Error: ${e.cause.message}`);
    process.exit(1);
  },
};

// ─── Entry Point (public API — unchanged signature) ────────────────────────

/**
 * Read a task. A placed role starts the task through the daemon gateway; a
 * custom role keeps the direct backend start.
 * Runs the Effect and converts typed errors to process.exit + console.error.
 */
export async function taskRead(
  chatroomId: string,
  options: TaskReadOptions,
  deps?: TaskReadDeps
): Promise<void> {
  const d = deps ?? (await createDefaultDeps());
  const layer = commandServicesLayerFromDeps(d);

  await Effect.runPromise(
    taskReadEffect(chatroomId, options).pipe(
      Effect.catch((err) => handleTaskReadError(err)),
      Effect.provide(layer)
    )
  );
}

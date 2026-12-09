/**
 * Get Next Task Command — entry point.
 *
 * Handles all pre-flight validation (auth, chatroom access, participant join,
 * init prompt) and then delegates to `GetNextTaskSession.start()`.
 * Phase 11: Migrated to Effect-TS with typed errors and injected session service.
 */

import { getCliInvocation } from '@workspace/backend/prompts/cli/command-surface.js';
import { Effect, Layer } from 'effect';

import { GetNextTaskSessionService } from './get-next-task-session-service.js';
import { resolveGetNextTaskCopy } from './resolve-copy.js';
import { GetNextTaskSession } from './session.js';
import { api, type Id } from '../../api.js';
import { getOtherSessionUrls, getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import {
  createPromptRecordWriter,
  type PromptSystemBody,
} from '../../infrastructure/convex/prompt-record-writer.js';
import { getMachineId } from '../../infrastructure/machine/index.js';
import {
  BackendService,
  BackendServiceLive,
  SessionService,
  SessionServiceLive,
} from '../../infrastructure/services/index.js';
import {
  createConvexTemplateBackend,
  type CliTemplateBackend,
} from '../../infrastructure/templates/index.js';
import {
  formatAuthError,
  formatConnectivityError,
  isNetworkError,
} from '../../utils/error-formatting.js';

// ─── Re-exports ─────────────────────────────────────────────────────────────

// fallow-ignore-next-line unused-type
export type { SessionParams, GetNextTaskResponse } from './session.js';
// fallow-ignore-next-line unused-export
export { GetNextTaskSession } from './session.js';
// fallow-ignore-next-line unused-export
export { GetNextTaskSessionService } from './get-next-task-session-service.js';

// ─── Types ──────────────────────────────────────────────────────────────────

interface GetNextTaskOptions {
  role: string;
  silent?: boolean | undefined;
}

/** Runtime template dependency. Tests substitute the port; production uses Convex. */
export interface GetNextTaskDeps {
  templates?: CliTemplateBackend | undefined;
}

// ─── Domain errors ─────────────────────────────────────────────────────────

export type GetNextTaskError =
  | { readonly _tag: 'NotAuthenticated' }
  | { readonly _tag: 'NotAuthorized'; readonly cause: Error }
  | { readonly _tag: 'JoinFailed'; readonly cause: Error }
  | { readonly _tag: 'SessionFailed'; readonly cause: Error };

// ─── Layer Factory ──────────────────────────────────────────────────────────

/**
 * Build Effect layers from module-level defaults (for the production entry point).
 */
async function buildDefaultLayer(): Promise<
  Layer.Layer<BackendService | SessionService | GetNextTaskSessionService>
> {
  const client = await getConvexClient();
  return Layer.mergeAll(
    BackendServiceLive({
      mutation: (endpoint, args) => client.mutation(endpoint, args),
      query: (endpoint, args) => client.query(endpoint, args),
    }),
    SessionServiceLive({
      getSessionId,
      getConvexUrl,
      getOtherSessionUrls,
    }),
    Layer.succeed(GetNextTaskSessionService, {
      createSession: (params) => new GetNextTaskSession(params),
    })
  );
}

// ─── Effect Program ────────────────────────────────────────────────────────

/**
 * Pure Effect program — no process.exit inside.
 * All errors are typed; caller (handleGetNextTaskError) decides how to handle them.
 */
// fallow-ignore-next-line unused-export complexity
export const getNextTaskEffect = (
  chatroomId: string,
  options: GetNextTaskOptions,
  deps: GetNextTaskDeps = {}
): Effect.Effect<
  void,
  GetNextTaskError,
  BackendService | SessionService | GetNextTaskSessionService
> =>
  // fallow-ignore-next-line complexity
  Effect.gen(function* () {
    const sessionService = yield* SessionService;
    const backend = yield* BackendService;
    const sessionFactory = yield* GetNextTaskSessionService;

    // 1. Get session ID (auth check)
    const sessionId = yield* sessionService.getSessionId();
    if (!sessionId) {
      const convexUrl = yield* sessionService.getConvexUrl();
      const otherUrls = yield* sessionService.getOtherSessionUrls();
      yield* Effect.sync(() => formatAuthError(convexUrl, otherUrls));
      return yield* Effect.fail<GetNextTaskError>({ _tag: 'NotAuthenticated' });
    }

    // 2. Get the Convex URL and the CLI invocation
    const convexUrl = yield* sessionService.getConvexUrl();
    const cli = getCliInvocation(convexUrl);

    // 3. Validate chatroom ID format
    if (
      !chatroomId ||
      typeof chatroomId !== 'string' ||
      chatroomId.length < 20 ||
      chatroomId.length > 40
    ) {
      yield* Effect.sync(() => {
        console.error(
          `❌ Invalid chatroom ID format: ID must be 20-40 characters (got ${chatroomId?.length || 0})`
        );
      });
      return yield* Effect.fail<GetNextTaskError>({
        _tag: 'NotAuthorized',
        cause: new Error('Invalid chatroom ID format'),
      });
    }
    if (!/^[a-zA-Z0-9_]+$/.test(chatroomId)) {
      yield* Effect.sync(() => {
        console.error(
          `❌ Invalid chatroom ID format: ID must contain only alphanumeric characters and underscores`
        );
      });
      return yield* Effect.fail<GetNextTaskError>({
        _tag: 'NotAuthorized',
        cause: new Error('Invalid chatroom ID characters'),
      });
    }

    // 4. Validate chatroom exists and user has access
    const chatroom = yield* backend
      .query<Record<string, unknown> | null>(api.chatrooms.get, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
      })
      .pipe(
        Effect.catch((e) => {
          const cause = e instanceof Error ? e : new Error(String(e));
          if (isNetworkError(e)) {
            formatConnectivityError(e, convexUrl);
          }
          return Effect.fail<GetNextTaskError>({ _tag: 'NotAuthorized', cause });
        })
      );

    if (!chatroom) {
      yield* Effect.sync(() => {
        console.error(`❌ Chatroom ${chatroomId} not found or access denied`);
      });
      return yield* Effect.fail<GetNextTaskError>({
        _tag: 'NotAuthorized',
        cause: new Error('Chatroom not found'),
      });
    }

    // 5. Generate a unique connection ID for this session
    const connectionId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

    // 6. Get this machine's stable ID (best-effort, non-critical)
    const machineId = yield* Effect.promise(() =>
      getMachineId()
        .then((id) => id ?? undefined)
        .catch(() => undefined as string | undefined)
    );

    // 7. Determine agent type from the latest submitted launch request
    // (best-effort; custom/manual agents have no daemon launch snapshot).
    type AgentConfig = { agentType: 'custom' | 'remote' };
    const lastSentRequest = yield* backend
      .query<AgentConfig | null>(api.agents.getLastSentLaunchRequest, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        role: options.role,
      })
      .pipe(Effect.catch(() => Effect.succeed(null as AgentConfig | null)));

    const participantAgentType = lastSentRequest?.agentType;

    // 8. Register presence in the chatroom before starting the subscription
    yield* backend
      .mutation<void>(api.participants.join, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        role: options.role,
        action: 'get-next-task:connecting',
        connectionId,
        machineId,
        agentType: participantAgentType,
      })
      .pipe(Effect.mapError((cause): GetNextTaskError => ({ _tag: 'JoinFailed', cause })));

    // 9. Log initial connection with timestamp
    if (!options.silent) {
      yield* Effect.sync(() => {
        const connectionTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
        console.log(`[${connectionTime}] ⏳ Connecting to chatroom as "${options.role}"...`);
      });
    }

    // 10. Fetch init prompt from backend (non-critical — swallow errors)
    type InitPromptResult = {
      prompt?: string | undefined;
      hasSystemPromptControl?: boolean | undefined;
      /** Additive: the backend advertises capture, so this session observes its init text. */
      promptSnapshotsEnabled?: boolean | undefined;
    } | null;
    const initPromptResult = yield* backend
      .query<InitPromptResult>(api.messages.getInitPrompt, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        role: options.role,
        convexUrl,
      })
      .pipe(Effect.catch(() => Effect.succeed(null as InitPromptResult)));

    if (initPromptResult?.prompt) {
      // Advisory copy only: resolve it inside the print branch so a silent or
      // failed init makes no extra call.
      const copy = yield* Effect.promise(() =>
        resolveGetNextTaskCopy(deps.templates ?? createConvexTemplateBackend())
      );

      yield* Effect.sync(() => {
        const connectedTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
        console.log(
          `[${connectedTime}] ✅ Connected. Blocking until the next user or team message resolves as a chatroom task...\n`
        );
        console.log(
          `💡 Session active (Level A). Each blocking get-next-task resolves with one chatroom task (Level B) when a message is ready; handoff completes Level B and the session continues with get-next-task.\n`
        );
        console.log(`⚠️ IMPORTANT: ${copy.reminder}\n`);

        if (!initPromptResult.hasSystemPromptControl) {
          console.log('<!-- REFERENCE: Agent Initialization');
          console.log('');
          console.log('═'.repeat(50));
          console.log('📋 AGENT INITIALIZATION PROMPT');
          console.log('═'.repeat(50));
          console.log('');
          console.log(copy.guidance);
          console.log('');
          console.log('═'.repeat(50));
          console.log('');
          console.log(initPromptResult.prompt);
          console.log('');
          console.log('═'.repeat(50));
          console.log('-->');
          console.log('');
        }
      });
    }

    // 11. Get the Convex client for the session (module-level, mockable in tests)
    const client = yield* Effect.promise(() => getConvexClient());

    // 12. Best-effort capture of the Chatroom instructions this session received (prd R2).
    //     Detached: the write overlaps the blocking task wait and never delays the prompt.
    // fallow-ignore-next-line complexity
    const systemPromptKey = yield* Effect.sync((): string | undefined => {
      if (initPromptResult?.promptSnapshotsEnabled !== true) return undefined;

      // A printed combined init prompt is exactly `prompt`; a query that reports the
      // remote owns the system prompt observed no Chatroom instructions and says so
      // explicitly. Anything else (no prompt, no control answer) stays unknown.
      const printedPrompt = initPromptResult.prompt;
      const body: PromptSystemBody | undefined =
        initPromptResult.hasSystemPromptControl === true
          ? { kind: 'none' }
          : printedPrompt !== undefined && printedPrompt !== ''
            ? { kind: 'combined_init', text: printedPrompt }
            : undefined;
      if (body === undefined) return undefined;

      const observed = createPromptRecordWriter({
        port: client,
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        role: options.role,
      }).observeSystemPrompt({ body });
      observed.observation.detach();
      return observed.systemKey;
    });

    // 13. Create and start the session
    const session = sessionFactory.createSession({
      chatroomId,
      role: options.role,
      silent: !!options.silent,
      sessionId,
      connectionId,
      cli,
      client,
      ...(systemPromptKey !== undefined ? { systemPromptKey } : {}),
    });

    yield* Effect.tryPromise({
      try: () => session.start(),
      catch: (e): GetNextTaskError => ({
        _tag: 'SessionFailed',
        cause: e instanceof Error ? e : new Error(String(e)),
      }),
    });
  });

// ─── Error Handler ─────────────────────────────────────────────────────────

/**
 * Maps typed errors to console output + process.exit(1).
 * This is the ONLY place process.exit is called in the Effect pipeline.
 */
function handleGetNextTaskError(err: GetNextTaskError): Effect.Effect<void> {
  return Effect.sync(() => {
    if (err._tag === 'NotAuthenticated') {
      // Message already printed in getNextTaskEffect — just exit
      process.exit(1);
    }
    if (err._tag === 'NotAuthorized') {
      // Message already printed in getNextTaskEffect — just exit
      process.exit(1);
    }
    if (err._tag === 'JoinFailed') {
      console.error(`\n❌ Failed to join chatroom: ${err.cause.message}`);
      process.exit(1);
    }
    if (err._tag === 'SessionFailed') {
      console.error(`\n❌ Session failed: ${err.cause.message}`);
      process.exit(1);
    }
  });
}

// ─── Entry Point (public API — unchanged signature) ──────────────────────

/**
 * Get next task from a chatroom.
 *
 * Handles all pre-flight validation (auth, chatroom access, participant join,
 * init prompt) and then delegates to `GetNextTaskSession.start()`.
 */
export async function getNextTask(
  chatroomId: string,
  options: GetNextTaskOptions,
  deps: GetNextTaskDeps = {}
): Promise<void> {
  const layer = await buildDefaultLayer();

  await Effect.runPromise(
    getNextTaskEffect(chatroomId, options, deps).pipe(
      Effect.catch((err) => handleGetNextTaskError(err)),
      Effect.provide(layer)
    )
  );
}

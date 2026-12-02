/**
 * Prompt-record writer — the CLI's one best-effort caller for prompt snapshot capture.
 *
 * A delivered handoff has two observations: the Chatroom instructions the receiving
 * session was given (`writeSystemPrompt`) and the exact text the delivery printed
 * (`writeDeliveredPrompt`). Capture is passive (prd R7): a failed write must never change
 * stdout, a receipt, an exit code or a task, so every submission swallows synchronous and
 * asynchronous failures and this module never logs its arguments — they carry prompt text.
 *
 * Two submission policies share one frozen payload so the CLI and the daemon stay aligned:
 * - `settle()` — CLI: wait for the write, bounded to `PROMPT_RECORD_SETTLE_MS` from the
 *   observation, then continue its own exit path regardless.
 * - `detach()` — daemon/native: never wait for a capture round-trip.
 *
 * @see services/backend/convex/promptRecords.ts
 */

import { randomUUID } from 'node:crypto';

import type { AgentHarness } from '@workspace/backend/src/domain/entities/agent.js';
import type {
  PromptDeliveryKind,
  PromptSystemBody,
} from '@workspace/backend/src/domain/entities/prompt-record.js';
import type { FunctionReference } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api, type Id } from '../../api.js';

export type { PromptSystemBody };

/** The only backend capability capture needs: the existing Convex client surface. */
export interface PromptRecordWritePort {
  mutation(
    endpoint: FunctionReference<'mutation'>,
    args: Record<string, unknown>
  ): Promise<unknown>;
}

/**
 * Longest the CLI waits for one capture after observing its output. Measured from
 * `observedAt`, so time already spent on cleanup is never waited twice.
 */
// fallow-ignore-next-line unused-export
export const PROMPT_RECORD_SETTLE_MS = 500;

export interface PromptRecordObservation {
  /** Dispatch time of the observed output, frozen before the write starts. */
  readonly observedAt: number;
  /** CLI policy: resolves within `PROMPT_RECORD_SETTLE_MS` of `observedAt`; never rejects. */
  settle(): Promise<void>;
  /** Daemon policy: returns immediately, never awaited, never throws. */
  detach(): void;
}

export interface ObservedSystemPrompt {
  /** Frozen observation key; this session's delivery observation carries it. */
  readonly systemKey: string;
  readonly observation: PromptRecordObservation;
}

export interface ObserveSystemPromptInput {
  /** `none` is an explicit observed absence, never an empty string. */
  body: PromptSystemBody;
  harness?: AgentHarness | undefined;
}

export interface ObserveDeliveredPromptInput {
  messageId: Id<'chatroom_messages'>;
  taskId: Id<'chatroom_tasks'>;
  deliveryKind: PromptDeliveryKind;
  /** The exact final text the agent received; omitted for a metadata-only confirmation. */
  text?: string | undefined;
  harness?: AgentHarness | undefined;
  /** The system observation of the same receiving session, when one was observed. */
  systemKey?: string | undefined;
}

export interface PromptRecordWriter {
  observeSystemPrompt(input: ObserveSystemPromptInput): ObservedSystemPrompt;
  observeDeliveredPrompt(input: ObserveDeliveredPromptInput): PromptRecordObservation;
}

export interface PromptRecordWriterParams {
  port: PromptRecordWritePort;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  /** Injected in tests; `Date.now` and `crypto.randomUUID` in production. */
  now?: (() => number) | undefined;
  newId?: (() => string) | undefined;
}

export function createPromptRecordWriter(params: PromptRecordWriterParams): PromptRecordWriter {
  const now = params.now ?? Date.now;
  const newId = params.newId ?? randomUUID;

  /**
   * One best-effort submit. The payload (ids, observed time, text) is frozen here, so a
   * client-level retry of this mutation repeats the same attempt instead of creating one.
   */
  const submit = (observedAt: number, call: () => Promise<unknown>): PromptRecordObservation => {
    const settled = (async () => {
      try {
        await call();
      } catch {
        // Passive capture (prd R7): an unavailable endpoint, a refusal or a disconnected
        // client never changes what the agent received or how the process exits.
      }
    })();

    return {
      observedAt,
      settle: () => settleWithin(settled, observedAt),
      detach: () => {
        // The rejection is already handled above; this only states the intent.
        void settled;
      },
    };
  };

  return {
    observeSystemPrompt(input) {
      const systemKey = newId();
      const observedAt = now();
      const observation = submit(observedAt, () =>
        params.port.mutation(api.promptRecords.writeSystemPrompt, {
          sessionId: params.sessionId,
          chatroomId: params.chatroomId,
          role: params.role,
          systemKey,
          observedAt,
          ...(input.harness !== undefined ? { harness: input.harness } : {}),
          body: input.body,
        })
      );
      return { systemKey, observation };
    },

    observeDeliveredPrompt(input) {
      const observedAt = now();
      const attemptId = newId();
      return submit(observedAt, () =>
        params.port.mutation(api.promptRecords.writeDeliveredPrompt, {
          sessionId: params.sessionId,
          chatroomId: params.chatroomId,
          messageId: input.messageId,
          taskId: input.taskId,
          role: params.role,
          deliveryKind: input.deliveryKind,
          attemptId,
          observedAt,
          ...(input.harness !== undefined ? { harness: input.harness } : {}),
          ...(input.systemKey !== undefined ? { systemKey: input.systemKey } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}),
        })
      );
    },
  };
}

/** Wait for one observation, but never longer than `PROMPT_RECORD_SETTLE_MS` from it. */
async function settleWithin(settled: Promise<void>, observedAt: number): Promise<void> {
  const remaining = Math.max(0, observedAt + PROMPT_RECORD_SETTLE_MS - Date.now());
  if (remaining === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

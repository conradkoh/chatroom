import type { Socket } from 'socket.io';
import type { z } from 'zod';
import { ZodError } from 'zod';

import {
  aiGatewayModelsListInputSchema,
  aiGatewaySnapshotInputSchema,
  connectionCheckKeySchema,
  connectionCreateSchema,
  connectionDeleteSchema,
  connectionRenameSchema,
  connectionReplaceKeySchema,
  connectionSetEnabledSchema,
  precedenceSetSchema,
} from './schemas.js';
import type { AppError } from '../../domain/entities/app-error.js';
import type { SocketAck } from '../../domain/entities/socket-ack.js';
import { normalizeError } from '../../infrastructure/socket/normalize-error.js';
import { AIGatewayError } from '../errors.js';
import type { AIGatewayRuntime } from '../runtime/ai-gateway-runtime.js';
import type { AIGatewayPushEvent, FieldName } from '../types.js';

type AckFn = (response: SocketAck<unknown>) => void;

function callAck(ack: unknown, response: SocketAck<unknown>): void {
  if (typeof ack === 'function') {
    (ack as AckFn)(response);
  }
}

function extractAck(args: unknown[]): { payload: unknown; ack: unknown } {
  const last = args[args.length - 1];
  if (typeof last === 'function') {
    return { payload: args.length > 1 ? args[0] : undefined, ack: last };
  }
  return { payload: args[0], ack: undefined };
}

const FIELD_NAMES: readonly FieldName[] = ['label', 'apiKey', 'connectionIds'];

function parseInput<T>(schema: z.ZodType<T>, payload: unknown): T {
  try {
    return schema.parse(payload ?? {});
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const rawField = issue?.path?.[0];
      const field =
        typeof rawField === 'string'
          ? FIELD_NAMES.find((candidate) => candidate === rawField)
          : undefined;
      if (field) {
        const message = issue?.message ?? 'Invalid value';
        throw new AIGatewayError('validation_error', message, { field, message });
      }
    }
    throw error;
  }
}

/**
 * Register the AI Gateway client events and push-event forwarding on one socket.
 * Always acks with the SocketAck envelope. Returns a cleanup function.
 */
// fallow-ignore-next-line complexity
export function registerAIGatewaySocketHandlers(
  socket: Socket,
  getRuntime: () => AIGatewayRuntime | undefined
): () => void {
  const cleanups: (() => void)[] = [];
  let cleaned = false;

  function runtimeOrThrow(): AIGatewayRuntime {
    const runtime = getRuntime();
    if (!runtime) {
      throw new AIGatewayError('internal_error', 'AI Gateway runtime is not available');
    }
    return runtime;
  }

  function registerEvent(
    event: string,
    handler: (payload: unknown, runtime: AIGatewayRuntime) => Promise<unknown> | unknown
  ): void {
    const listener = async (...args: unknown[]) => {
      const { payload, ack } = extractAck(args);
      try {
        const runtime = runtimeOrThrow();
        const data = await handler(payload, runtime);
        callAck(ack, { ok: true, data });
      } catch (error) {
        let appError: AppError;
        try {
          appError = normalizeError(error);
        } catch {
          appError = { code: 'internal_error', message: 'Unknown error' };
        }
        callAck(ack, { ok: false, error: appError });
      }
    };
    socket.on(event, listener);
    cleanups.push(() => {
      socket.off(event, listener);
    });
  }

  registerEvent('aiGateway.snapshot', (payload, runtime) => {
    parseInput(aiGatewaySnapshotInputSchema, payload);
    return runtime.getSnapshot();
  });

  registerEvent('aiGateway.models.list', async (payload, runtime) => {
    parseInput(aiGatewayModelsListInputSchema, payload);
    return runtime.listModels();
  });

  registerEvent('aiGateway.connection.create', (payload, runtime) => {
    const input = parseInput(connectionCreateSchema, payload);
    return runtime.createConnection(input);
  });

  registerEvent('aiGateway.connection.rename', (payload, runtime) => {
    const input = parseInput(connectionRenameSchema, payload);
    return runtime.renameConnection(input);
  });

  registerEvent('aiGateway.connection.replaceKey', (payload, runtime) => {
    const input = parseInput(connectionReplaceKeySchema, payload);
    return runtime.replaceConnectionKey(input);
  });

  registerEvent('aiGateway.connection.setEnabled', (payload, runtime) => {
    const input = parseInput(connectionSetEnabledSchema, payload);
    return runtime.setConnectionEnabled(input);
  });

  registerEvent('aiGateway.connection.delete', (payload, runtime) => {
    const input = parseInput(connectionDeleteSchema, payload);
    return runtime.deleteConnection(input);
  });

  registerEvent('aiGateway.connection.checkKey', (payload, runtime) => {
    const input = parseInput(connectionCheckKeySchema, payload);
    return runtime.checkConnectionKey(input);
  });

  registerEvent('aiGateway.precedence.set', (payload, runtime) => {
    const input = parseInput(precedenceSetSchema, payload);
    return runtime.setPrecedence(input);
  });

  const runtime = getRuntime();
  const unsubscribe = runtime?.subscribe((event: AIGatewayPushEvent) => {
    socket.emit(event.name, event.data);
  });
  if (unsubscribe) {
    cleanups.push(unsubscribe);
  }

  return () => {
    if (cleaned) return;
    cleaned = true;
    for (const cleanup of cleanups) cleanup();
    cleanups.length = 0;
  };
}

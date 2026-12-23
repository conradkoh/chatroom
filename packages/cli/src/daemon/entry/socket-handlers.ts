import type { Server, Socket } from 'socket.io';

import { api } from '../../api.js';
import { cliTaskReadRequestSchema } from '../../infrastructure/cli-gateway/contract.js';
import type { BackendOps } from '../../infrastructure/deps/index.js';
import type { EventStreamEntry } from '../../infrastructure/log-server/log-store.js';
import { asConvexSessionId } from '../../utils/session-id.js';
import type { AIGatewayRuntime } from '../ai-gateway/index.js';
import { registerAIGatewaySocketHandlers } from '../ai-gateway/index.js';
import type { SocketAck } from '../domain/entities/socket-ack.js';
import { createEventStreamHistoryUseCase } from '../domain/usecase/event-stream-history.js';
import { getLocalWebHealth } from '../domain/usecase/get-local-web-health.js';
import { listHarnessHistory } from '../domain/usecase/list-harness-history.js';
import { createLogDimensionsUseCase } from '../domain/usecase/log-dimensions.js';
import { createLogEventIngestionUseCase } from '../domain/usecase/log-event-ingestion.js';
import { createLogHistoryUseCase } from '../domain/usecase/log-history.js';
import { createLogSourcesUseCase } from '../domain/usecase/log-sources.js';
import { createSubscribeEventStreamUseCase } from '../domain/usecase/subscribe-event-stream.js';
import { createSubscribeLogStreamUseCase } from '../domain/usecase/subscribe-log-stream.js';
import type { HarnessStreamRepository } from '../infrastructure/repository/harness-stream-repository.js';
import type { LogRepository } from '../infrastructure/repository/log-repository.js';
import { normalizeError } from '../infrastructure/socket/normalize-error.js';
import {
  chatroomEventIngestInputSchema,
  debugStateInputSchema,
  eventStreamHistoryInputSchema,
  harnessHistoryInputSchema,
  logHistoryInputSchema,
  logDimensionsInputSchema,
  logSourcesInputSchema,
} from '../infrastructure/socket/schemas.js';
import type { EventStreamHub } from '../local-web/server/event-stream-hub.js';
import type { LogStreamEvent, LogStreamHub } from '../local-web/server/log-stream-hub.js';
import type { HarnessStreamEvent, StreamHub } from '../local-web/server/stream-hub.js';
import type { CliGatewayService } from '../services/cli-gateway-service/index.js';

export type RegisterSocketHandlersDeps = {
  port: number;
  harnessStreamRepo: HarnessStreamRepository;
  streamHub: StreamHub;
  logRepo?: LogRepository | undefined;
  logStreamHub?: LogStreamHub | undefined;
  eventStreamHub?: EventStreamHub | undefined;
  backend?: BackendOps | undefined;
  sessionId?: string | undefined;
  debugState?: ((chatroomId: string) => unknown | Promise<unknown>) | undefined;
  cliGateway?: CliGatewayService | undefined;
  aiGateway?: AIGatewayRuntime | undefined;
};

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

/**
 * Resolves the `daemon.debug.state` payload: the chatroom's local read model
 * enriched with the CLI gateway log ring when the gateway is available.
 */
async function resolveDebugStatePayload(
  deps: RegisterSocketHandlersDeps,
  payload: unknown
): Promise<unknown> {
  if (!deps.debugState) throw new Error('daemon debug state is not configured');
  const { chatroomId } = debugStateInputSchema.parse(payload ?? {});
  const data = await deps.debugState(chatroomId);
  if (data && typeof data === 'object' && deps.cliGateway) {
    (data as Record<string, unknown>).cliGateway = deps.cliGateway.debugState();
  }
  return data;
}

export function registerSocketHandlers(io: Server, deps: RegisterSocketHandlersDeps): void {
  const logHistory = deps.logRepo ? createLogHistoryUseCase({ reader: deps.logRepo }) : undefined;
  const eventStreamHistory = deps.logRepo
    ? createEventStreamHistoryUseCase({ reader: deps.logRepo })
    : undefined;
  const logEventIngestion = deps.logRepo
    ? createLogEventIngestionUseCase({ writer: deps.logRepo })
    : undefined;
  const logSources = deps.logRepo ? createLogSourcesUseCase({ reader: deps.logRepo }) : undefined;
  const logDimensions = deps.logRepo
    ? createLogDimensionsUseCase({ reader: deps.logRepo })
    : undefined;
  const subscribeLogStream = deps.logStreamHub
    ? createSubscribeLogStreamUseCase({ hub: deps.logStreamHub })
    : undefined;
  const subscribeEventStream = deps.eventStreamHub
    ? createSubscribeEventStreamUseCase({ hub: deps.eventStreamHub })
    : undefined;
  io.on('connection', (socket: Socket) => {
    const streamUnsubs: (() => void)[] = [];
    const aiGatewayCleanup = registerAIGatewaySocketHandlers(socket, () => deps.aiGateway);

    socket.on('health.get', (...args) => {
      const { ack } = extractAck(args);
      try {
        const data = getLocalWebHealth(deps.port);
        callAck(ack, { ok: true, data });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('cli.handoff', async (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!deps.cliGateway) throw new Error('CLI gateway is not configured');
        const data = await deps.cliGateway.handoff(
          payload as Parameters<CliGatewayService['handoff']>[0]
        );
        callAck(ack, { ok: true, data });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('cli.taskRead', async (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!deps.cliGateway) throw new Error('CLI gateway is not configured');
        const data = await deps.cliGateway.taskRead(cliTaskReadRequestSchema.parse(payload));
        callAck(ack, { ok: true, data });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('daemon.debug.state', async (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        const data = await resolveDebugStatePayload(deps, payload);
        callAck(ack, { ok: true, data });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('harness.history', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        const parsed = harnessHistoryInputSchema.parse(payload ?? {});
        const data = listHarnessHistory(deps.harnessStreamRepo, parsed);
        callAck(ack, { ok: true, data });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('harness.stream.subscribe', (...args) => {
      const { ack } = extractAck(args);
      try {
        const send = (event: HarnessStreamEvent) => {
          socket.emit('harness.stream', event);
        };
        const unsub = deps.streamHub.subscribe(send);
        streamUnsubs.push(unsub);
        callAck(ack, { ok: true, data: { subscribed: true } });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('logs.history', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!logHistory) throw new Error('log history use case not configured');
        callAck(ack, {
          ok: true,
          data: logHistory(logHistoryInputSchema.parse(payload ?? {})),
        });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('eventStream.ingest', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!logEventIngestion) throw new Error('log event ingestion use case not configured');
        const event = chatroomEventIngestInputSchema.parse(payload);
        const entry = logEventIngestion(event);
        deps.eventStreamHub?.publish(entry);
        callAck(ack, { ok: true, data: entry });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('eventStream.history', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!eventStreamHistory) throw new Error('event stream use case not configured');
        const input = eventStreamHistoryInputSchema.parse(payload ?? {});
        callAck(ack, { ok: true, data: eventStreamHistory(input) });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('eventStream.stream.subscribe', (...args) => {
      const { ack } = extractAck(args);
      try {
        if (!subscribeEventStream) throw new Error('event stream use case not configured');
        const unsub = subscribeEventStream((event: EventStreamEntry) =>
          socket.emit('eventStream.stream', event)
        );
        streamUnsubs.push(unsub);
        callAck(ack, { ok: true, data: { subscribed: true } });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('logs.sources', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!logSources) throw new Error('log sources use case not configured');
        const parsed = logSourcesInputSchema.parse(payload ?? {});
        callAck(ack, { ok: true, data: logSources(parsed.limit) });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('logs.dimensions', (...args) => {
      const { payload, ack } = extractAck(args);
      try {
        if (!logDimensions) throw new Error('log dimensions use case not configured');
        const parsed = logDimensionsInputSchema.parse(payload ?? {});
        callAck(ack, { ok: true, data: logDimensions(parsed) });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('chatrooms.list', async (...args) => {
      const { ack } = extractAck(args);
      try {
        if (!deps.backend || !deps.sessionId) throw new Error('backend session not configured');
        const chatrooms = (await deps.backend.query(api.chatrooms.listByUser, {
          sessionId: asConvexSessionId(deps.sessionId),
        })) as { _id: string; name?: string | undefined; teamName?: string | undefined }[];
        callAck(ack, {
          ok: true,
          data: {
            chatrooms: chatrooms.map((c) => ({
              id: c._id,
              displayName: c.name?.trim() || c.teamName?.trim() || c._id,
            })),
          },
        });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });
    socket.on('logs.stream.subscribe', (...args) => {
      const { ack } = extractAck(args);
      try {
        if (!subscribeLogStream) throw new Error('log stream use case not configured');
        const unsub = subscribeLogStream((event: LogStreamEvent) =>
          socket.emit('logs.stream', event)
        );
        streamUnsubs.push(unsub);
        callAck(ack, { ok: true, data: { subscribed: true } });
      } catch (err) {
        callAck(ack, { ok: false, error: normalizeError(err) });
      }
    });

    socket.on('disconnect', () => {
      aiGatewayCleanup();
      for (const unsub of streamUnsubs) unsub();
    });
  });
}

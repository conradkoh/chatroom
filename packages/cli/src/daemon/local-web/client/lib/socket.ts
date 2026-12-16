import { io, type Socket } from 'socket.io-client';

import type {
  ChatroomsListAck,
  HealthGetAck,
  LogLine,
  LogsDimensionsAck,
  LogsHistoryAck,
  LogsSourcesAck,
  LogHistoryInput,
  EventStreamHistoryAck,
  EventStreamHistoryInput,
  EventStreamEntry,
  DaemonDebugStateAck,
} from '../api/types.js';

let socket: Socket | null = null;
let daemonSocket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({ transports: ['websocket'], autoConnect: true });
  }
  return socket;
}

export async function emitWithAck<T>(event: string, payload?: unknown): Promise<T> {
  const s = getSocket();
  await ensureConnected(s);
  if (payload === undefined) {
    return s.emitWithAck(event) as Promise<T>;
  }
  return s.emitWithAck(event, payload) as Promise<T>;
}

export function subscribeEvent<T>(event: string, listener: (data: T) => void): () => void {
  const s = getSocket();
  s.connect();
  s.on(event, listener);
  return () => {
    s.off(event, listener);
  };
}

export async function fetchHealth(): Promise<HealthGetAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('health.get') as Promise<HealthGetAck>;
}

export async function fetchDaemonDebugState(chatroomId: string): Promise<DaemonDebugStateAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('daemon.debug.state', { chatroomId }) as Promise<DaemonDebugStateAck>;
}
async function ensureConnected(s: Socket): Promise<void> {
  if (!s.connected) {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        s.off('connect', onConnect);
        s.off('connect_error', onError);
      };
      s.on('connect', onConnect);
      s.on('connect_error', onError);
      s.connect();
    });
  }
}
export async function fetchLogHistory(input: LogHistoryInput): Promise<LogsHistoryAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('logs.history', input) as Promise<LogsHistoryAck>;
}
export async function fetchLogDimensions(
  chatroomId: string,
  limit?: number
): Promise<LogsDimensionsAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('logs.dimensions', { chatroomId, limit }) as Promise<LogsDimensionsAck>;
}
export async function fetchChatrooms(): Promise<ChatroomsListAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('chatrooms.list') as Promise<ChatroomsListAck>;
}
export async function fetchLogSources(limit?: number): Promise<LogsSourcesAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('logs.sources', { limit }) as Promise<LogsSourcesAck>;
}

/** The daemon's own ingestion client for event-stream ingestion on loopback. */
export async function ingestChatroomEvent(
  event: Record<string, unknown>,
  port: number
): Promise<void> {
  if (!daemonSocket) {
    daemonSocket = io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      autoConnect: true,
    });
  }
  const s = daemonSocket;
  await ensureConnected(s);
  const response = (await s.emitWithAck('eventStream.ingest', event)) as {
    ok: boolean;
    error?: { message?: string | undefined } | undefined;
  };
  if (!response.ok) {
    throw new Error(response.error?.message ?? 'Failed to ingest chatroom event');
  }
}
export async function fetchEventStreamHistory(
  input?: EventStreamHistoryInput
): Promise<EventStreamHistoryAck> {
  const s = getSocket();
  await ensureConnected(s);
  return s.emitWithAck('eventStream.history', input ?? {}) as Promise<EventStreamHistoryAck>;
}
export function subscribeEventStream(onEntry: (entry: EventStreamEntry) => void): () => void {
  const s = getSocket();
  s.connect();
  s.emit('eventStream.stream.subscribe');
  s.on('eventStream.stream', onEntry);
  return () => s.off('eventStream.stream', onEntry);
}
export function subscribeLogStream(onLine: (line: LogLine) => void): () => void {
  const s = getSocket();
  s.connect();
  s.emit('logs.stream.subscribe');
  s.on('logs.stream', onLine);
  return () => s.off('logs.stream', onLine);
}

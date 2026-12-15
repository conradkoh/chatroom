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

const TOKEN_STORAGE_KEY = 'chatroom.localWebToken';

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

/**
 * Reads the daemon's `#token=` link, persists it, strips the hash, else returns the stored token.
 *
 * The daemon prints `http://127.0.0.1:<port>/#token=<token>` at startup and rotates the token on
 * every start, so a stale stored token only ever fails the handshake with `LOCAL_WEB_UNAUTHORIZED`.
 */
export function getLocalWebToken(): string | null {
  if (!isBrowser()) return null;
  const rawHash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const fromHash = new URLSearchParams(rawHash).get('token');
  if (fromHash) {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, fromHash);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    return fromHash;
  }
  return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

let socket: Socket | null = null;
let daemonSocket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({
      transports: ['websocket'],
      autoConnect: true,
      auth: { token: getLocalWebToken() ?? undefined },
    });
    socket.on('connect_error', (error: Error) => {
      if (error.message === 'LOCAL_WEB_UNAUTHORIZED') {
        console.error(
          'Daemon UI unauthorized. Open the daemon UI from the link the daemon prints at startup.'
        );
      }
    });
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

/**
 * The daemon's own ingestion client. The token is passed explicitly: the daemon process has just
 * rotated it, and the token file is not readable from a room container.
 */
export async function ingestChatroomEvent(
  event: Record<string, unknown>,
  port: number,
  token: string
): Promise<void> {
  if (!daemonSocket) {
    daemonSocket = io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      autoConnect: true,
      auth: { token },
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

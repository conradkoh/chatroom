import { io } from 'socket.io-client';

import { readLocalWebTokenSync } from '../../daemon/local-web/server/local-web-token.js';
import { getMachineId } from '../../infrastructure/machine/storage.js';

type SocketError = {
  message?: string | undefined;
  code?: string | undefined;
  details?: unknown | undefined;
};
type SocketResponse<T> = { ok: true; data: T } | { ok: false; error?: SocketError | undefined };

export class LocalDaemonServerError extends Error {
  readonly code: string | undefined;
  readonly details: unknown | undefined;

  constructor(error: SocketError) {
    super(error.message ?? 'Daemon request failed');
    this.name = 'LocalDaemonServerError';
    this.code = error.code;
    this.details = error.details;
  }
}

export interface LocalDaemonRequestOptions {
  /** Explicit token (tests). */
  token?: string | null | undefined;
  /** Machine id used to find the token file; defaults to the current machine. */
  machineId?: string | null | undefined;
  /** Overrides `~/.chatroom` (tests). */
  homeDir?: string | undefined;
}

/** The token the daemon rotated at startup, or null when it cannot be read. */
// fallow-ignore-next-line unused-export
export async function resolveLocalDaemonToken(
  options: LocalDaemonRequestOptions = {}
): Promise<string | null> {
  if (options.token !== undefined) return options.token;
  const machineId = options.machineId ?? (await getMachineId());
  return machineId ? readLocalWebTokenSync(machineId, options.homeDir) : null;
}

/** Request a diagnostic payload from the daemon's loopback-only local web API. */
export async function requestLocalDaemon<T>(
  port: number,
  event: string,
  payload?: unknown,
  options: LocalDaemonRequestOptions = {}
): Promise<T> {
  const token = await resolveLocalDaemonToken(options);
  const socket = io(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    autoConnect: false,
    timeout: 2_000,
    auth: { token: token ?? undefined },
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        socket.off('connect', onConnect);
        socket.off('connect_error', onError);
      };
      socket.once('connect', onConnect);
      socket.once('connect_error', onError);
      socket.connect();
    });

    const response = (await socket
      .timeout(10_000)
      .emitWithAck(event, payload)) as SocketResponse<T>;
    if (!response.ok) {
      throw toLocalDaemonServerError(response, event);
    }
    return response.data;
  } finally {
    socket.disconnect();
  }
}

/** Maps a failed socket ack to the typed local-daemon error. */
function toLocalDaemonServerError(
  response: { ok: false; error?: SocketError | undefined },
  event: string
): LocalDaemonServerError {
  const error = response.error ?? {};
  return new LocalDaemonServerError({
    message: error.message ?? `Daemon request failed: ${event}`,
    code: error.code,
    details: error.details,
  });
}

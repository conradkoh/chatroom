import type { SocketAck } from '../../domain/entities/socket-ack.js';

type AckFn = (response: SocketAck<unknown>) => void;

export function callAck(ack: unknown, response: SocketAck<unknown>): void {
  if (typeof ack === 'function') {
    (ack as AckFn)(response);
  }
}

export function extractAck(args: unknown[]): { payload: unknown; ack: unknown } {
  const last = args[args.length - 1];
  if (typeof last === 'function') {
    return { payload: args.length === 1 ? undefined : args[0], ack: last };
  }
  return { payload: args[0], ack: undefined };
}

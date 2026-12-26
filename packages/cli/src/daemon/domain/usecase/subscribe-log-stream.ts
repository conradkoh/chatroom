import type { LogEntry } from '../entities/log-history.js';

export type LogStreamEvent = LogEntry;

/** Subscription port for the local log stream. */
export interface LogStreamSubscriberPort {
  subscribe(listener: (event: LogStreamEvent) => void): () => void;
}

export function createSubscribeLogStreamUseCase(deps: { hub: LogStreamSubscriberPort }) {
  return (onEvent: (event: LogStreamEvent) => void): (() => void) => deps.hub.subscribe(onEvent);
}

import type { EventStreamEntry } from '../entities/event-stream-entry.js';

/** Subscription port for the local event stream. */
export interface EventStreamSubscriberPort {
  subscribe(listener: (event: EventStreamEntry) => void): () => void;
}

export function createSubscribeEventStreamUseCase(deps: { hub: EventStreamSubscriberPort }) {
  return (onEvent: (event: EventStreamEntry) => void): (() => void) => deps.hub.subscribe(onEvent);
}

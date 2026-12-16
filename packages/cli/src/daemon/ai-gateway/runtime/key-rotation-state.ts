import { randomUUID } from 'node:crypto';

import type { KeyRotationEventView, KeyRotationView } from '../types.js';

// fallow-ignore-next-line unused-export
export const MAX_RECENT_KEY_ROTATIONS = 100;

function cloneEvent(event: KeyRotationEventView): KeyRotationEventView {
  return { ...event };
}

/**
 * Volatile key-rotation counter and bounded newest-first event list for one daemon run.
 * Stores operational metadata only and never persists.
 */
export class AIGatewayKeyRotationState {
  private total = 0;
  private recent: KeyRotationEventView[] = [];

  reset(): void {
    this.total = 0;
    this.recent = [];
  }

  // fallow-ignore-next-line unused-class-member
  record(input: Omit<KeyRotationEventView, 'id'>): {
    total: number;
    event: KeyRotationEventView;
  } {
    const event: KeyRotationEventView = { id: randomUUID(), ...input };
    this.total += 1;
    this.recent.unshift(event);
    if (this.recent.length > MAX_RECENT_KEY_ROTATIONS) {
      this.recent.splice(MAX_RECENT_KEY_ROTATIONS);
    }
    return { total: this.total, event: cloneEvent(event) };
  }

  getView(): KeyRotationView {
    return {
      total: this.total,
      recent: this.recent.map(cloneEvent),
    };
  }
}

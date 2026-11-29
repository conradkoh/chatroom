// fallow-ignore-file unused-export
// `BREAKOUT_STATUS_DISPLAY` is consumed inside this file and `BREAKOUT_STATUS_DOT_BASE` is consumed
// inside this file plus `BreakoutRoomsLoadingState` (the skeleton dot must stay the same size as
// the real one), but fallow's `ignoreExportsUsedInFile` covers type/interface exports only, so
// in-file consts need this exemption too. `breakoutStatusEntry` and `breakoutStatusDescription`
// are the public vocabulary accessors; the room header consumes `breakoutStatusLabel` and
// `breakoutDotClass`.
/**
 * The single breakout status vocabulary: one label, dot class and description per
 * `BreakoutDisplayStatus`. Colour is never the only signal — every dot renders beside its
 * label. Class names use the existing `chatroom-status-*` tokens (see
 * `utils/activityStatusDisplay.ts`), so no new colour names are introduced.
 */
import type { BreakoutDisplayStatus } from '@workspace/backend/src/domain/entities/breakout-room';

/** Square-dot base classes, identical to `INDICATOR_BASE` in `utils/activityStatusDisplay.ts`. */
export const BREAKOUT_STATUS_DOT_BASE = 'w-1.5 h-1.5 flex-shrink-0';

export interface BreakoutStatusDisplayEntry {
  label: string;
  dotClassName: string;
  description: string;
}

export const BREAKOUT_STATUS_DISPLAY: Record<BreakoutDisplayStatus, BreakoutStatusDisplayEntry> = {
  starting: {
    label: 'Starting',
    dotClassName: 'bg-chatroom-status-info animate-chatroom-status-pulse',
    description: 'The room is starting its container',
  },
  running: {
    label: 'Running',
    dotClassName: 'bg-chatroom-status-success',
    description: 'Agents are working',
  },
  waiting_for_you: {
    label: 'Waiting for you',
    dotClassName: 'bg-chatroom-status-warning',
    description: 'The room needs your review or input',
  },
  idle: {
    label: 'Idle',
    dotClassName: 'bg-chatroom-text-muted opacity-40',
    description: 'No work in progress',
  },
  stopped: {
    label: 'Stopped',
    dotClassName: 'border border-chatroom-text-muted bg-transparent',
    description: 'The container is stopped',
  },
  failed: {
    label: 'Failed',
    dotClassName: 'bg-chatroom-status-error',
    description: 'The room could not start or stopped with an error',
  },
  retired: {
    label: 'Retired',
    dotClassName: 'bg-chatroom-text-muted opacity-40',
    description: 'Read-only',
  },
  machine_offline: {
    label: 'Machine offline',
    dotClassName: 'bg-chatroom-text-muted opacity-60',
    description: 'The machine is offline',
  },
};

export function breakoutStatusEntry(status: BreakoutDisplayStatus): BreakoutStatusDisplayEntry {
  return BREAKOUT_STATUS_DISPLAY[status];
}

export function breakoutStatusLabel(status: BreakoutDisplayStatus): string {
  return BREAKOUT_STATUS_DISPLAY[status].label;
}

export function breakoutStatusDescription(status: BreakoutDisplayStatus): string {
  return BREAKOUT_STATUS_DISPLAY[status].description;
}

/** Base dot classes plus the status colour, ready for a `<span aria-hidden>`. */
export function breakoutDotClass(status: BreakoutDisplayStatus): string {
  return `${BREAKOUT_STATUS_DOT_BASE} ${BREAKOUT_STATUS_DISPLAY[status].dotClassName}`;
}

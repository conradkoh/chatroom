import { describe, expect, it } from 'vitest';

import {
  BREAKOUT_STATUS_DISPLAY,
  BREAKOUT_STATUS_DOT_BASE,
  breakoutDotClass,
  breakoutStatusDescription,
  breakoutStatusLabel,
} from './breakoutStatusDisplay';

describe('breakoutStatusDisplay', () => {
  it('maps all eight display statuses to their exact label and dot class', () => {
    expect(BREAKOUT_STATUS_DISPLAY).toEqual({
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
    });
  });

  it('prefixes the shared square-dot base classes exactly once', () => {
    expect(breakoutDotClass('running')).toBe(
      `${BREAKOUT_STATUS_DOT_BASE} bg-chatroom-status-success`
    );
    expect(breakoutDotClass('stopped')).toBe(
      `${BREAKOUT_STATUS_DOT_BASE} border border-chatroom-text-muted bg-transparent`
    );
  });

  it('exposes the label and description accessors', () => {
    expect(breakoutStatusLabel('machine_offline')).toBe('Machine offline');
    expect(breakoutStatusDescription('retired')).toBe('Read-only');
  });
});

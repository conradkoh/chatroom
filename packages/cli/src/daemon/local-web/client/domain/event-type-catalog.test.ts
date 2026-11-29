import { describe, expect, it } from 'vitest';

import { getClassificationStyle } from './event-classification';
import { EVENT_TYPE_CATALOG, resolveEventTypeMeta } from './event-type-catalog';

describe('event type catalog', () => {
  it('resolves known and unknown types', () => {
    expect(resolveEventTypeMeta('agent.exited')).toEqual({
      label: 'Agent Exited',
      classification: 'error',
    });
    expect(resolveEventTypeMeta('task.custom').classification).toBe('success');
    expect(Object.keys(EVENT_TYPE_CATALOG)).toHaveLength(52);
    expect(EVENT_TYPE_CATALOG).toHaveProperty('daemon.reportRepositoryLedger');
    expect(EVENT_TYPE_CATALOG).toHaveProperty('daemon.uploadMachineBackup');
    expect(resolveEventTypeMeta('daemon.breakoutEnsure')).toEqual({
      label: 'Breakout Provision',
      classification: 'muted',
    });
    expect(resolveEventTypeMeta('daemon.breakoutStop')).toEqual({
      label: 'Breakout Stop',
      classification: 'muted',
    });
    expect(resolveEventTypeMeta('legacy.custom').classification).toBe('muted');
  });
  it('resolves classification styles', () => {
    expect(getClassificationStyle('error').badge).toContain('status-error');
  });
});

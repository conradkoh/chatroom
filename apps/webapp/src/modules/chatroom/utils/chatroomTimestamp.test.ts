import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatTimeOfDay, formatTimestamp, formatTimestampFull } from './chatroomTimestamp';

describe('formatTimestamp', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-15T12:00:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats timestamps', () => {
    const current = new Date('2026-06-12T22:00:00').getTime();
    expect(formatTimestamp(current)).toBe('12th June, 10:00pm');
    expect(formatTimestampFull(current)).toBe('12th June 2026, 10:00pm');
  });

  it('includes the year for a timestamp in a different year', () => {
    const previous = new Date('2025-06-12T22:00:00').getTime();
    const next = new Date('2027-06-12T22:00:00').getTime();

    expect(formatTimestamp(previous)).toBe('12th June 2025, 10:00pm');
    expect(formatTimestamp(next)).toBe('12th June 2027, 10:00pm');
  });
});

describe('formatTimeOfDay', () => {
  it('formats a time of day without the date', () => {
    const at = Date.UTC(2023, 10, 15, 12, 14, 22);

    expect(formatTimeOfDay(at)).toMatch(/^\d{1,2}:\d{2}(am|pm)$/);
  });

  it('matches the time part of the full timestamp', () => {
    const at = Date.UTC(2023, 10, 15, 12, 14, 22);

    expect(formatTimeOfDay(at)).toBe(formatTimestampFull(at).split(', ').at(-1));
  });
});

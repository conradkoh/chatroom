import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatTimeOfDay, formatTimestamp, formatTimestampFull } from './chatroomTimestamp';

describe('formatTimestamp', () => {
  beforeEach(() => {
    // Pin "now" to a fixed year and use local time strings, so the pinned clock
    // and the fixtures fall in the same zone whichever zone the runner uses.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-15T12:00:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('omits the year for a timestamp in the pinned year', () => {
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
  // Local-time constructor keeps the expected wall clock the same in every zone.
  const at = new Date(2023, 10, 15, 12, 14, 22).getTime();

  it('formats an afternoon time of day without the date', () => {
    expect(formatTimeOfDay(at)).toBe('12:14pm');
  });

  it('formats a midnight time of day in 12-hour form', () => {
    expect(formatTimeOfDay(new Date(2023, 10, 15, 0, 5, 22).getTime())).toBe('12:05am');
  });

  it('formats the same time inside the full timestamp', () => {
    expect(formatTimestampFull(at)).toBe('15th November 2023, 12:14pm');
  });
});

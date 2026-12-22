import { describe, expect, it } from 'vitest';

import { formatTimestamp } from './format-timestamp.js';

describe('formatTimestamp', () => {
  it('formats an instant as UTC seconds with a space separator', () => {
    expect(formatTimestamp(new Date('2026-01-02T03:04:05.678Z'))).toBe('2026-01-02 03:04:05');
  });

  it('converts a non-UTC offset instant to UTC before formatting', () => {
    expect(formatTimestamp(new Date('2026-01-02T23:30:00-02:00'))).toBe('2026-01-03 01:30:00');
  });
});

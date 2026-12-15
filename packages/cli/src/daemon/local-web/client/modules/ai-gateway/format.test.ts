import { describe, expect, it, vi } from 'vitest';

import {
  formatCooldownLabel,
  formatFailureKind,
  formatGatewayDateTime,
  formatGatewayTime,
  formatSessionLabel,
} from './format';

vi.mock('@/lib/format-local-timestamp', () => ({
  formatLocalLogTime: (ms: number) => `TIME(${ms})`,
  formatLocalLogDateTime: (ms: number) => `DATETIME(${ms})`,
}));

const at = '2026-01-02T03:04:05.000Z';
const atMs = 1767323045000;

describe('AI Gateway formatting', () => {
  it('maps every failure kind to its label and falls back to Failure', () => {
    expect(formatFailureKind('rate_limit')).toBe('Rate limit');
    expect(formatFailureKind('quota')).toBe('Quota exhausted');
    expect(formatFailureKind('auth')).toBe('Invalid key');
    expect(formatFailureKind('overload')).toBe('Provider overload');
    expect(formatFailureKind('network')).toBe('Network error');
    expect(formatFailureKind(undefined)).toBe('Failure');
  });

  it('formats valid ISO timestamps and returns empty text for missing or invalid values', () => {
    expect(formatGatewayTime(at)).toBe(`TIME(${atMs})`);
    expect(formatGatewayTime(undefined)).toBe('');
    expect(formatGatewayTime('not-a-date')).toBe('');
    expect(formatGatewayDateTime(at)).toBe(`DATETIME(${atMs})`);
    expect(formatGatewayDateTime(undefined)).toBe('');
    expect(formatGatewayDateTime('not-a-date')).toBe('');
  });

  it('formats session labels with an eight-character prefix', () => {
    expect(formatSessionLabel('9f2a1c3d-aaaa-bbbb-cccc-000000000000')).toBe('Session 9f2a1c3d');
    expect(formatSessionLabel(undefined)).toBe('No session');
  });

  it('formats cooldown labels and falls back when the timestamp is invalid', () => {
    expect(formatCooldownLabel(at)).toBe(`Cooling down until TIME(${atMs})`);
    expect(formatCooldownLabel(undefined)).toBe('Cooling down');
    expect(formatCooldownLabel('not-a-date')).toBe('Cooling down');
  });
});

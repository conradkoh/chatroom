import { describe, expect, it, vi } from 'vitest';

import {
  formatCooldownLabel,
  formatFailureKind,
  formatGatewayDateTime,
  formatGatewayTime,
  formatKeyCheckStatus,
  formatKeyRotationFailureKind,
  formatKeyRotationOutcome,
  formatLatency,
  formatSessionLabel,
  formatTrafficOutcome,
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

  it('maps every traffic outcome to its exact label', () => {
    expect(formatTrafficOutcome('success')).toBe('Success');
    expect(formatTrafficOutcome('failover_success')).toBe('Failover success');
    expect(formatTrafficOutcome('all_failed')).toBe('Failed');
    expect(formatTrafficOutcome('unconfigured')).toBe('Unconfigured');
    expect(formatTrafficOutcome('client_error')).toBe('Client error');
    expect(formatTrafficOutcome('aborted')).toBe('Client cancelled');
  });

  it('formats latency in milliseconds and clamps negatives', () => {
    expect(formatLatency(0)).toBe('0 ms');
    expect(formatLatency(842)).toBe('842 ms');
    expect(formatLatency(-1)).toBe('0 ms');
    expect(formatLatency(12.6)).toBe('13 ms');
  });

  it('maps every key check status to its exact label', () => {
    expect(formatKeyCheckStatus('checking')).toBe('Checking…');
    expect(formatKeyCheckStatus('valid')).toBe('Valid');
    expect(formatKeyCheckStatus('invalid')).toBe('Invalid key');
    expect(formatKeyCheckStatus('rate_limited')).toBe('Rate limited or exhausted');
    expect(formatKeyCheckStatus('could_not_verify')).toBe('Could not verify');
  });

  it('maps key rotation failure kinds without reusing the quota failure label', () => {
    expect(formatKeyRotationFailureKind('rate_limit')).toBe('Rate limit');
    expect(formatKeyRotationFailureKind('quota')).toBe('Exhausted');
    expect(formatFailureKind('quota')).toBe('Quota exhausted');
  });

  it('maps key rotation outcomes to exact labels', () => {
    expect(formatKeyRotationOutcome('success')).toBe('Succeeded');
    expect(formatKeyRotationOutcome('failure')).toBe('Failed');
    expect(formatKeyRotationOutcome('no_next')).toBe('No next connection');
  });
});

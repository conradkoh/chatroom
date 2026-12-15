import { describe, expect, it } from 'vitest';

import { parseCooldownHint, parseUsageCooldown } from './cooldown.js';

const NOW = 1_800_000_000_000;
const MAX = 15 * 60 * 1000;

describe('parseCooldownHint', () => {
  it('parses retry-after-ms', () => {
    expect(parseCooldownHint({ 'retry-after-ms': '1500' }, '', NOW)).toEqual({
      until: NOW + 1500,
    });
  });

  it('parses retry-after seconds', () => {
    expect(parseCooldownHint({ 'retry-after': '30' }, '', NOW)).toEqual({
      until: NOW + 30_000,
    });
  });

  it('parses retry-after as an HTTP date', () => {
    const at = new Date(NOW + 45_000).toUTCString();
    expect(parseCooldownHint({ 'retry-after': at }, '', NOW)).toEqual({
      until: Math.floor((NOW + 45_000) / 1000) * 1000,
    });
  });

  it('parses anthropic-ratelimit-reset as ISO, epoch seconds, or duration', () => {
    const iso = new Date(NOW + 20_000).toISOString();
    expect(parseCooldownHint({ 'anthropic-ratelimit-reset': iso }, '', NOW)).toEqual({
      until: NOW + 20_000,
    });
    expect(
      parseCooldownHint({ 'anthropic-ratelimit-reset': String((NOW + 20_000) / 1000) }, '', NOW)
    ).toEqual({ until: NOW + 20_000 });
    expect(parseCooldownHint({ 'anthropic-ratelimit-reset': '12' }, '', NOW)).toEqual({
      until: NOW + 12_000,
    });
  });

  it('parses body resetsAt when present', () => {
    const body = JSON.stringify({
      error: { code: 'GoUsageLimitError', resetsAt: new Date(NOW + 60_000).toISOString() },
    });
    expect(parseCooldownHint({}, body, NOW)).toEqual({ until: NOW + 60_000 });
  });

  it('clamps a long hint to 15 minutes', () => {
    expect(parseCooldownHint({ 'retry-after': '3600' }, '', NOW)).toEqual({ until: NOW + MAX });
    const body = JSON.stringify({ resetsAt: new Date(NOW + 3 * MAX).toISOString() });
    expect(parseCooldownHint({}, body, NOW)).toEqual({ until: NOW + MAX });
  });

  it('ignores past hints and returns undefined when absent', () => {
    expect(parseCooldownHint({}, '', NOW)).toEqual({ until: undefined });
    expect(
      parseCooldownHint(
        { 'retry-after': new Date(NOW - 10_000).toUTCString() },
        '{"resetsAt":"2000-01-01T00:00:00.000Z"}',
        NOW
      )
    ).toEqual({ until: undefined });
    expect(parseCooldownHint({ 'retry-after': 'not-a-date' }, 'plain text', NOW)).toEqual({
      until: undefined,
    });
  });

  it('uses the earliest positive hint when several are present', () => {
    expect(
      parseCooldownHint(
        { 'retry-after-ms': '500', 'retry-after': '60' },
        JSON.stringify({ resetsAt: new Date(NOW + 120_000).toISOString() }),
        NOW
      )
    ).toEqual({ until: NOW + 500 });
  });
});

describe('parseUsageCooldown', () => {
  it('returns the earliest future resetsAt among rate-limited meters', () => {
    const body = {
      usage: {
        rolling: { status: 'rate-limited', resetsAt: new Date(NOW + 60_000).toISOString() },
        weekly: { status: 'rate-limited', resetsAt: new Date(NOW + 120_000).toISOString() },
        monthly: { status: 'ok', resetsAt: new Date(NOW + 10_000).toISOString() },
      },
    };
    expect(parseUsageCooldown(body, NOW)).toBe(NOW + 60_000);
  });

  it('ignores past resets and clamps to 15 minutes', () => {
    expect(
      parseUsageCooldown(
        {
          usage: {
            rolling: { status: 'rate-limited', resetsAt: new Date(NOW - 1000).toISOString() },
            weekly: { status: 'rate-limited', resetsAt: new Date(NOW + 2 * MAX).toISOString() },
          },
        },
        NOW
      )
    ).toBe(NOW + MAX);
  });

  it('returns undefined for malformed bodies and non-rate-limited meters', () => {
    expect(parseUsageCooldown(null, NOW)).toBeUndefined();
    expect(parseUsageCooldown({ usage: { rolling: { status: 'ok' } } }, NOW)).toBeUndefined();
    expect(parseUsageCooldown({ usage: { rolling: {} } }, NOW)).toBeUndefined();
  });
});

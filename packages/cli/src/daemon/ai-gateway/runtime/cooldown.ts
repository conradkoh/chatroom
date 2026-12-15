import type { IncomingHttpHeaders } from 'node:http';

import { getHeaderValue } from './protocol.js';

export interface CooldownHint {
  until: number | undefined;
}

export const MAX_COOLDOWN_MS = 15 * 60 * 1000;

function clampCooldownUntil(now: number, until: number | undefined): number | undefined {
  if (until === undefined || !Number.isFinite(until) || until <= now) return undefined;
  return Math.min(until, now + MAX_COOLDOWN_MS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePositiveNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return undefined;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return numeric;
}

function parseDurationOrDate(value: string, now: number): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const seconds = parsePositiveNumber(trimmed);
  if (seconds !== undefined) return now + seconds * 1000;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseMilliseconds(value: string, now: number): number | undefined {
  const numeric = parsePositiveNumber(value);
  return numeric === undefined ? undefined : now + numeric;
}

function parseAnthropicReset(value: string, now: number): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const numeric = parsePositiveNumber(trimmed);
  if (numeric !== undefined) {
    if (numeric > 1e12) return numeric;
    if (numeric > 1e9) return numeric * 1000;
    return now + numeric * 1000;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function collectBodyResetsAt(value: unknown, out: number[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectBodyResetsAt(item, out);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    if ((key === 'resetsAt' || key === 'resets_at') && typeof entry === 'string') {
      const parsed = Date.parse(entry);
      if (Number.isFinite(parsed)) out.push(parsed);
      continue;
    }
    collectBodyResetsAt(entry, out);
  }
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12) return value;
    if (value > 1e9) return value * 1000;
  }
  return undefined;
}

export function parseCooldownHint(
  headers: IncomingHttpHeaders,
  bodyText: string,
  now: number
): CooldownHint {
  const candidates: number[] = [];
  const push = (candidate: number | undefined) => {
    if (candidate !== undefined && candidate > now) candidates.push(candidate);
  };

  const retryAfterMs = getHeaderValue(headers, 'retry-after-ms');
  if (retryAfterMs) push(parseMilliseconds(retryAfterMs, now));

  const retryAfter = getHeaderValue(headers, 'retry-after');
  if (retryAfter) push(parseDurationOrDate(retryAfter, now));

  for (const header of [
    'anthropic-ratelimit-reset',
    'anthropic-ratelimit-requests-reset',
    'anthropic-ratelimit-tokens-reset',
  ]) {
    const value = getHeaderValue(headers, header);
    if (value) push(parseAnthropicReset(value, now));
  }

  if (bodyText.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      const bodyCandidates: number[] = [];
      collectBodyResetsAt(parsed, bodyCandidates);
      for (const candidate of bodyCandidates) push(candidate);
    } catch {
      // Ignore non-JSON error bodies.
    }
  }

  if (candidates.length === 0) return { until: undefined };
  const earliest = Math.min(...candidates);
  return { until: clampCooldownUntil(now, earliest) };
}

/** Earliest future `resetsAt` among `status: "rate-limited"` usage meters, clamped to 15 minutes. */
export function parseUsageCooldown(body: unknown, now: number): number | undefined {
  if (!isRecord(body)) return undefined;
  const usage = isRecord(body.usage) ? body.usage : body;

  const candidates: number[] = [];
  for (const meter of Object.values(usage)) {
    if (!isRecord(meter) || meter.status !== 'rate-limited') continue;
    const reset = parseTimestamp(meter.resetsAt ?? meter.resets_at);
    if (reset !== undefined && reset > now) candidates.push(reset);
  }
  if (candidates.length === 0) return undefined;
  return clampCooldownUntil(now, Math.min(...candidates));
}

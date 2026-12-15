import type { UpstreamKeyProbe } from './upstream.js';

export type KeyCheckFinalStatus = 'valid' | 'invalid' | 'rate_limited' | 'could_not_verify';

export interface KeyCheckResult {
  status: KeyCheckFinalStatus;
  httpStatus?: number;
  reason?: string;
}

const USAGE_ERROR_MARKERS = [
  'gousagelimiterror',
  'freeusagelimiterror',
  'budgetlimiterror',
] as const;

const QUOTA_USAGE_TEXT_PATTERN =
  /insufficient (?:quota|balance|credits?)|\bquota exceeded\b|\bquota has been exceeded\b|\bbudget exceeded\b|\busage[ _-]?limit(?: reached| exceeded)?\b|\blimit exhausted\b|\bout of credits\b|\bcredit limit\b|\bcredit balance\b|\bpackage expired\b/i;

const AUTH_REJECTION_PATTERN =
  /invalid[_\s-]?api[_\s-]?key|incorrect api key|api key (?:is )?(?:invalid|revoked|expired)|revoked api key|authentication_error|permission_denied|permission_error|api_key_invalid/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeMeterName(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
  return safe || 'usage';
}

// fallow-ignore-next-line complexity
function parseResetTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12) return new Date(value).toISOString();
    if (value > 1e9) return new Date(value * 1000).toISOString();
  }
  return undefined;
}

function isLimitedMeter(meter: Record<string, unknown>): boolean {
  if (meter.status === 'rate-limited') return true;
  return (
    typeof meter.percent === 'number' && Number.isFinite(meter.percent) && meter.percent >= 100
  );
}

function limitedMeterReason(name: string, meter: Record<string, unknown>): string {
  const reset = parseResetTimestamp(meter.resetsAt ?? meter.resets_at);
  const meterName = sanitizeMeterName(name);
  return reset
    ? `Usage limit reached on ${meterName} (resets at ${reset})`
    : `Usage limit reached on ${meterName}`;
}

// fallow-ignore-next-line complexity
function classifyUsageBody(bodyText: string, status: number): KeyCheckResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 'valid', httpStatus: status, reason: 'Key accepted' };
  }
  if (!isRecord(parsed)) {
    return { status: 'valid', httpStatus: status, reason: 'Key accepted' };
  }
  const usage = isRecord(parsed.usage) ? parsed.usage : parsed;
  for (const [name, meter] of Object.entries(usage)) {
    if (!isRecord(meter) || !isLimitedMeter(meter)) continue;
    return {
      status: 'rate_limited',
      httpStatus: status,
      reason: limitedMeterReason(name, meter),
    };
  }
  return { status: 'valid', httpStatus: status, reason: 'Key accepted' };
}

// fallow-ignore-next-line complexity
function classifyForbidden(bodyText: string): 'rate_limited' | 'invalid' {
  const lower = bodyText.toLowerCase();
  if (AUTH_REJECTION_PATTERN.test(bodyText)) return 'invalid';
  if (USAGE_ERROR_MARKERS.some((marker) => lower.includes(marker))) return 'rate_limited';
  if (lower.includes('entitlementerror')) return 'invalid';
  if (QUOTA_USAGE_TEXT_PATTERN.test(bodyText)) return 'rate_limited';
  return 'invalid';
}

/**
 * Pure classifier for a key-check usage probe. Never includes keys, headers, or raw bodies
 * in the result; reasons are constructed from status codes, sanitized meter names, and codes.
 */
// fallow-ignore-next-line complexity
export function classifyKeyCheck(input: {
  probe: UpstreamKeyProbe;
  timeoutMs: number;
  now: number;
}): KeyCheckResult | null {
  const { probe, timeoutMs } = input;
  if (probe.kind === 'aborted') return null;
  if (probe.kind === 'timeout') {
    return { status: 'could_not_verify', reason: `Timed out after ${timeoutMs} ms` };
  }
  if (probe.kind === 'network_error') {
    return {
      status: 'could_not_verify',
      reason: probe.code ? `Network error (${probe.code})` : 'Network error',
    };
  }

  const status = probe.status;
  if (status >= 200 && status < 300) {
    return classifyUsageBody(probe.bodyText, status);
  }
  if (status === 401) {
    return { status: 'invalid', httpStatus: status, reason: 'Invalid API key (HTTP 401)' };
  }
  if (status === 402) {
    return {
      status: 'rate_limited',
      httpStatus: status,
      reason: 'Credits or usage limit reached (HTTP 402)',
    };
  }
  if (status === 403) {
    if (classifyForbidden(probe.bodyText) === 'rate_limited') {
      return {
        status: 'rate_limited',
        httpStatus: status,
        reason: 'Usage limit reached (HTTP 403)',
      };
    }
    return { status: 'invalid', httpStatus: status, reason: 'Key rejected (HTTP 403)' };
  }
  if (status === 429) {
    return { status: 'rate_limited', httpStatus: status, reason: 'Rate limited (HTTP 429)' };
  }
  if (status === 400) {
    if (AUTH_REJECTION_PATTERN.test(probe.bodyText)) {
      return { status: 'invalid', httpStatus: status, reason: 'Invalid API key (HTTP 400)' };
    }
    return {
      status: 'could_not_verify',
      httpStatus: status,
      reason: 'Unexpected response (HTTP 400)',
    };
  }
  if (status === 408 || status === 409 || status >= 500) {
    return {
      status: 'could_not_verify',
      httpStatus: status,
      reason: `Upstream error (HTTP ${status})`,
    };
  }
  return {
    status: 'could_not_verify',
    httpStatus: status,
    reason: `Unexpected response (HTTP ${status})`,
  };
}

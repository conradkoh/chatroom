/** Shared helpers for provider usage meters. */

function sanitizeMeterToken(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
}

/** Cap a provider meter name to a safe token. */
export function sanitizeMeterName(raw: string): string {
  return sanitizeMeterToken(raw) || 'usage';
}

/** Sanitize a provider meter status token; undefined when no allowed character remains. */
export function sanitizeMeterStatus(raw: string): string | undefined {
  return sanitizeMeterToken(raw) || undefined;
}

function toIsoTimestamp(milliseconds: number): string | undefined {
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function epochToMilliseconds(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  if (value > 1e12) return value;
  if (value > 1e9) return value * 1000;
  return undefined;
}

/** Normalize an ISO 8601 string or epoch seconds/milliseconds to an ISO string. */
export function parseResetTimestamp(value: unknown): string | undefined {
  const milliseconds = typeof value === 'string' ? Date.parse(value) : epochToMilliseconds(value);
  return milliseconds !== undefined && Number.isFinite(milliseconds)
    ? toIsoTimestamp(milliseconds)
    : undefined;
}

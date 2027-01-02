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

/** Normalize an ISO 8601 string or epoch seconds/milliseconds to an ISO string. */
// fallow-ignore-next-line complexity
export function parseResetTimestamp(value: unknown): string | undefined {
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

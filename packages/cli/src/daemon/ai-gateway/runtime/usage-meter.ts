/** Shared helpers for provider usage meters. */

/** Cap a provider meter name to a safe token. */
export function sanitizeMeterName(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
  return safe || 'usage';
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

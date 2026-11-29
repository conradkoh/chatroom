/**
 * Stable fingerprint for harness list + versions — used to detect when a
 * refreshCapabilities push is needed even if the model snapshot is unchanged.
 *
 * The breakout report is folded in when supplied, so a Docker or credential change
 * forces a push. Without a report the string is the legacy two-part form.
 */
export function harnessCapabilitiesFingerprint(
  harnesses: readonly string[],
  versions: Record<string, unknown>,
  breakout?: unknown
): string {
  const h = [...harnesses].sort().join('\u0001');
  const keys = Object.keys(versions).sort();
  const v = keys.map((k) => `${k}:${JSON.stringify(versions[k] ?? null)}`).join('\u0002');
  const b = breakout === undefined ? '' : `\u0003${JSON.stringify(breakout)}`;
  return `${h}::${v}${b}`;
}

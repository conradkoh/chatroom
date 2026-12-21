/**
 * Daemon log timestamp formatting — the UTC `YYYY-MM-DD HH:mm:ss` prefix on daemon log lines.
 */

/**
 * Formats one instant for a daemon log line. The output is UTC with a space separator.
 * The entry layer keeps its own copy in `entry/daemon-utils.ts`; this module is the domain home.
 */
export function formatTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace('T', ' ').substring(0, 19);
}

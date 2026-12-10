/**
 * In-container probe response.
 *
 * The probe prints one JSON line. The daemon reads the last non-empty line so
 * a shell banner or a warning printed before the response cannot break the
 * handshake. This module is shared by the container command and the daemon.
 */

import { FleetProtocolError } from '../protocol.js';

export interface ProbeResponse {
  v: 1;
  credential?: string;
  version?: string;
  pong?: boolean;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse the last non-empty stdout line. Throws `FleetProtocolError` when invalid. */
// fallow-ignore-next-line complexity
export function parseProbeResponse(stdout: string): ProbeResponse {
  const line = stdout
    .split('\n')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .at(-1);
  if (line === undefined) throw new FleetProtocolError('The probe returned no output.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new FleetProtocolError('The probe output is not valid JSON.');
  }
  if (!isRecord(parsed) || parsed['v'] !== 1) {
    throw new FleetProtocolError('The probe output does not match protocol version 1.');
  }

  const response: ProbeResponse = { v: 1 };
  if (typeof parsed['credential'] === 'string') response.credential = parsed['credential'];
  if (typeof parsed['version'] === 'string') response.version = parsed['version'];
  if (typeof parsed['pong'] === 'boolean') response.pong = parsed['pong'];
  if (typeof parsed['error'] === 'string') response.error = parsed['error'];
  return response;
}

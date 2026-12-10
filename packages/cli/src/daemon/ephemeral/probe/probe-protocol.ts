/**
 * Probe response from inside a machine.
 *
 * The probe prints one JSON line. The daemon reads the last non-empty line so
 * a shell banner or a warning printed before the response cannot break the
 * handshake. This module is shared by the probe command and the daemon.
 *
 * The response crosses a container boundary, so it is external input: the
 * schema parses it once and the TypeScript type is derived from the schema.
 */

import { z } from 'zod';

import { FleetProtocolError } from '../protocol.js';

const probeResponseSchema = z.object({
  v: z.literal(1),
  credential: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  pong: z.boolean().optional(),
  error: z.string().min(1).optional(),
});
export type ProbeResponse = z.infer<typeof probeResponseSchema>;

/** Parse the last non-empty stdout line. Throws `FleetProtocolError` when invalid. */
export function parseProbeResponse(stdout: string): ProbeResponse {
  const line = stdout
    .split('\n')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .at(-1);
  if (line === undefined) throw new FleetProtocolError('The probe returned no output.');

  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    throw new FleetProtocolError('The probe output is not valid JSON.');
  }

  const parsed = probeResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new FleetProtocolError(
      `The probe output does not match protocol version 1: ${parsed.error.message}`
    );
  }
  return parsed.data;
}

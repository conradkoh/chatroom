/**
 * Fleet wire protocol.
 *
 * Both legs use the same framing: one JSON object per line, version 2. A
 * request names one operation and an argument object. A response is either a
 * result or a named cause with a human message.
 *
 * The host CLI speaks this protocol over the `AF_UNIX` socket. The daemon
 * speaks the same shape to the in-machine probe over Docker exec, but the
 * probe writes a single unsolicited line and takes no request.
 *
 * Every request, result and cause is a zod schema. The TypeScript types are
 * derived from those schemas, so a runtime check and its type cannot disagree.
 */

import { EPHEMERAL_CREDENTIAL_WARNINGS } from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { z } from 'zod';

export const PROTOCOL_VERSION = 2;
/** One request or response line must not exceed this size. */
export const MAX_LINE_BYTES = 1024 * 1024;

/**
 * Every failure the fleet can report. `protocol-error` covers a malformed
 * request line; the other values map to the PRD R11 causes.
 */
// fallow-ignore-next-line unused-export
export const FLEET_CAUSES = [
  'docker-unavailable',
  'docker-socket-denied',
  'docker-api-error',
  'image-missing',
  'image-pull-failed',
  'unknown-machine',
  'machine-stopped',
  'handshake-timeout',
  'rejected-handshake',
  'daemon-not-running',
  'state-unreadable',
  'backend-unavailable',
  'registration-timeout',
  'credential-revoked',
  'workspace-missing',
  'workspace-copy-failed',
  'protocol-error',
] as const;
export type FleetCause = (typeof FLEET_CAUSES)[number];

/** Merged view state for one ephemeral machine. */
const fleetStateViewSchema = z.enum(['running', 'stopped', 'orphaned', 'not-found']);
export type FleetStateView = z.infer<typeof fleetStateViewSchema>;

const fleetMachineViewSchema = z.object({
  /** The ephemeral machine id: the runtime short id. */
  machineId: z.string().min(1),
  /** The full runtime id. Not a chatroom_machines.machineId. */
  runtimeId: z.string().min(1),
  type: z.literal('docker'),
  state: fleetStateViewSchema,
  image: z.string().min(1),
  createdAt: z.string().min(1),
  channel: z.string().min(1),
  cause: z.enum(['runtime', 'daemon-stop', 'previous-daemon-run', 'unrecorded']).optional(),
});
export type FleetMachineView = z.infer<typeof fleetMachineViewSchema>;

const createViewSchema = z.object({
  machineId: z.string().min(1),
  runtimeId: z.string().min(1),
  type: z.literal('docker'),
  image: z.string().min(1),
  state: z.literal('running'),
  createdAt: z.string().min(1),
  /** The one setup warning the host reports, when it has one. */
  credentialWarning: z.enum(EPHEMERAL_CREDENTIAL_WARNINGS).optional(),
});
export type CreateView = z.infer<typeof createViewSchema>;

const pingViewSchema = z.object({
  machineId: z.string().min(1),
  runtimeId: z.string().min(1),
  version: z.string().min(1),
  image: z.string().min(1),
  rttMs: z.number().nonnegative(),
  versionMismatch: z.boolean(),
});
export type PingView = z.infer<typeof pingViewSchema>;

/**
 * The backend half of a delete. `deleted` means the outbox has nothing left to
 * send; `pending` means the outbox kept the entry and the daemon retries;
 * `skipped` means no backend session exists, so the backend did nothing.
 */
const backendDeleteOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('deleted') }),
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('skipped'), reason: z.string().min(1) }),
]);
export type BackendDeleteOutcome = z.infer<typeof backendDeleteOutcomeSchema>;

const deleteViewSchema = z.object({
  machineId: z.string().min(1),
  runtimeId: z.string().min(1),
  removed: z.enum(['docker-container', 'record-only']),
  backend: backendDeleteOutcomeSchema,
});
export type DeleteView = z.infer<typeof deleteViewSchema>;

const daemonStatusViewSchema = z.object({
  running: z.literal(true),
  pid: z.number().int().positive(),
  channel: z.string().min(1),
  stateDir: z.string().min(1),
  machines: z.number().int().nonnegative(),
});
export type DaemonStatusView = z.infer<typeof daemonStatusViewSchema>;

/**
 * The result shape of each operation. `parseFleetResult` validates a decoded
 * response against the schema for its operation.
 */
export interface FleetOpResults {
  status: DaemonStatusView;
  create: CreateView;
  list: FleetMachineView[];
  ping: PingView;
  delete: DeleteView;
  shutdown: { stopped: number };
}

const fleetResultSchemas: { [K in FleetOp]: z.ZodType<FleetOpResults[K]> } = {
  status: daemonStatusViewSchema,
  create: createViewSchema,
  list: z.array(fleetMachineViewSchema),
  ping: pingViewSchema,
  delete: deleteViewSchema,
  shutdown: z.object({ stopped: z.number().int().nonnegative() }),
};

const fleetErrorBodySchema = z.object({
  cause: z.enum(FLEET_CAUSES),
  message: z.string(),
  hint: z.string().optional(),
});
export type FleetErrorBody = z.infer<typeof fleetErrorBodySchema>;

const emptyArgsSchema = z.strictObject({});
const createArgsSchema = z.strictObject({
  type: z.literal('docker').optional(),
  image: z.string().min(1).optional(),
  /** Copy this host directory into a new per-create workspace before the create. */
  fromDir: z.string().min(1).optional(),
});
const machineIdArgsSchema = z.strictObject({ machineId: z.string().min(1) });

const requestEnvelope = { v: z.literal(PROTOCOL_VERSION), id: z.string().min(1) };

const fleetRequestSchema = z.discriminatedUnion('op', [
  z.object({ ...requestEnvelope, op: z.literal('status'), args: emptyArgsSchema }),
  z.object({ ...requestEnvelope, op: z.literal('create'), args: createArgsSchema }),
  z.object({ ...requestEnvelope, op: z.literal('list'), args: emptyArgsSchema }),
  z.object({ ...requestEnvelope, op: z.literal('ping'), args: machineIdArgsSchema }),
  z.object({ ...requestEnvelope, op: z.literal('delete'), args: machineIdArgsSchema }),
  z.object({ ...requestEnvelope, op: z.literal('shutdown'), args: emptyArgsSchema }),
]);
export type FleetRequest = z.infer<typeof fleetRequestSchema>;
/** One operation name, derived from the request union. */
export type FleetOp = FleetRequest['op'];
/** Argument shape for one operation, derived from the request union. */
export type FleetOpArgs<Op extends FleetOp> = Extract<FleetRequest, { op: Op }>['args'];

export type FleetResponse =
  | { v: typeof PROTOCOL_VERSION; id: string; ok: true; result: unknown }
  | { v: typeof PROTOCOL_VERSION; id: string; ok: false; error: FleetErrorBody };

export class FleetProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FleetProtocolError';
  }
}

const responseEnvelope = { v: z.literal(PROTOCOL_VERSION), id: z.string().min(1) };

const responseSchema = z.discriminatedUnion('ok', [
  z.object({ ...responseEnvelope, ok: z.literal(true), result: z.unknown() }),
  z.object({ ...responseEnvelope, ok: z.literal(false), error: fleetErrorBodySchema }),
]);

/** Encode one protocol line. The newline is part of the frame. */
export function encodeLine(value: FleetRequest | FleetResponse): string {
  return `${JSON.stringify(value)}\n`;
}

function assertLineSize(line: string): void {
  if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
    throw new FleetProtocolError(`Protocol line exceeds ${MAX_LINE_BYTES} bytes`);
  }
}

/** Reject a line from another protocol version with one clear message. */
function assertVersion(value: unknown): void {
  const version = (value as { v?: unknown } | null | undefined)?.v;
  if (typeof version !== 'number' || version === PROTOCOL_VERSION) return;
  throw new FleetProtocolError(
    `Fleet protocol version mismatch: this CLI speaks version ${PROTOCOL_VERSION} and the other end sent version ${version}. Both ends must ship together.`
  );
}

/** Decode one request line. Throws `FleetProtocolError` on any invalid shape. */
export function decodeRequest(line: string): FleetRequest {
  assertLineSize(line);
  const value = parseJson(line);
  assertVersion(value);
  const parsed = fleetRequestSchema.safeParse(value);
  if (!parsed.success) {
    throw new FleetProtocolError(`Invalid fleet request: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Decode one response line. Throws `FleetProtocolError` on any invalid shape. */
export function decodeResponse(line: string): FleetResponse {
  assertLineSize(line);
  const value = parseJson(line);
  assertVersion(value);
  const parsed = responseSchema.safeParse(value);
  if (!parsed.success) {
    throw new FleetProtocolError(`Invalid fleet response: ${parsed.error.message}`);
  }
  return parsed.data;
}

/**
 * Validate one decoded response result against the schema for its operation.
 * Throws `FleetProtocolError` when the result does not match.
 */
export function parseFleetResult<Op extends FleetOp>(op: Op, result: unknown): FleetOpResults[Op] {
  // The mapped lookup cannot prove the link between the generic key and the
  // mapped value type, so this one cast restores the schema-to-result pairing.
  const schema = fleetResultSchemas[op] as z.ZodType<FleetOpResults[Op]>;
  const parsed = schema.safeParse(result);
  if (!parsed.success) {
    throw new FleetProtocolError(`Invalid fleet ${op} result: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** First 12 characters of a runtime id. */
export function shortIdOf(id: string): string {
  return id.slice(0, 12);
}

function parseJson(line: string): unknown {
  const trimmed = line.trim();
  if (trimmed.length === 0) throw new FleetProtocolError('Protocol line is empty');
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new FleetProtocolError('Protocol line is not valid JSON');
  }
}

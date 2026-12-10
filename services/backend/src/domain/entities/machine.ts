/**
 * Machine entity — the machine-kind, fleet-state and fleet-field vocabulary.
 *
 * `chatroom_machines.type` is absent for a registered machine and `'ephemeral'`
 * for a machine that the ephemeral fleet reports. An untyped row always reads as
 * registered. The in-machine daemon owns its ephemeral row and never converts it.
 *
 * `fleetState` belongs to ephemeral rows only. It is a transitional projection
 * for the Machines card: slice 3 removes the host mirror, so the in-machine
 * daemon writes liveness through the machine-status path, not `fleetState`.
 *
 * The fleet field rules are pure predicates, so the machine registration and the
 * ephemeral delete validate a value the same way and map a failure to their own
 * error. See `delete-ephemeral-machine.ts` and `machines.register`.
 *
 * One tuple per domain drives the type, the Convex validator and the schema
 * field, so the schema and the call sites cannot drift.
 *
 * @see docs/conventions/domain-models.md
 */

import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

// ─── Machine kind ───────────────────────────────────────────────────────────

/** Machine kinds stored in `chatroom_machines.type`. An absent value means `registered`. */
const MACHINE_TYPES = ['registered', 'ephemeral'] as const;

/** TS type of a machine kind. */
export type MachineType = (typeof MACHINE_TYPES)[number];

/** Convex validator for `chatroom_machines.type`. */
export const machineTypeValidator = v.union(...toLiteralValidators(MACHINE_TYPES));

// ─── Fleet state ────────────────────────────────────────────────────────────

/** Fleet states the backend stores for an ephemeral row. The card shows two. */
const EPHEMERAL_FLEET_STATES = ['running', 'stopped'] as const;

/** TS type of a stored fleet state. */
export type EphemeralFleetState = (typeof EPHEMERAL_FLEET_STATES)[number];

/** Convex validator for `chatroom_machines.fleetState`. */
export const ephemeralFleetStateValidator = v.union(...toLiteralValidators(EPHEMERAL_FLEET_STATES));

// ─── Fleet field rules ──────────────────────────────────────────────────────

/** Longest machine id the backend stores. */
export const MAX_MACHINE_ID_LENGTH = 128;

/** Longest fleet image reference the backend stores. */
export const MAX_FLEET_IMAGE_LENGTH = 512;

/** Tolerance for a host clock that runs ahead of the backend clock. */
const FUTURE_CREATED_AT_TOLERANCE_MS = 5 * 60 * 1000;

/** True when a machine id is a non-empty, bounded string. */
export function isValidMachineId(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_MACHINE_ID_LENGTH;
}

/** True when a fleet image reference is a non-empty, bounded string. */
export function isValidFleetImage(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_FLEET_IMAGE_LENGTH;
}

/** True when a host creation time is a positive integer epoch time that is not ahead of `now`. */
export function isValidFleetCreatedAt(value: number, now: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= now + FUTURE_CREATED_AT_TOLERANCE_MS;
}

// ─── Derived helpers ────────────────────────────────────────────────────────

/** Read a stored machine kind. An untyped row is a registered machine. */
export function normalizeMachineType(type: MachineType | undefined): MachineType {
  return type ?? 'registered';
}

/**
 * Machine entity — the machine-kind, fleet-state and fleet-field vocabulary.
 *
 * Phase 1 keeps the retired `'ephemeral'` kind and fleet fields accepted in the
 * schema so existing rows still validate while the purge migration removes them.
 * Phase 2 removes `ephemeral` from the machine kinds and drops the fleet
 * validators. A registered machine never writes these fields.
 *
 * `chatroom_machines.type` is absent for a registered machine. An untyped row
 * always reads as registered.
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
// fallow-ignore-next-line unused-type
export type EphemeralFleetState = (typeof EPHEMERAL_FLEET_STATES)[number];

/** Convex validator for `chatroom_machines.fleetState`. */
export const ephemeralFleetStateValidator = v.union(...toLiteralValidators(EPHEMERAL_FLEET_STATES));

// ─── Fleet field rules ──────────────────────────────────────────────────────

/** Longest machine id the backend stores. */
export const MAX_MACHINE_ID_LENGTH = 128;

/** Longest fleet image reference the backend stores. */
// fallow-ignore-next-line unused-export
export const MAX_FLEET_IMAGE_LENGTH = 512;

/** Tolerance for a host clock that runs ahead of the backend clock. */
const FUTURE_CREATED_AT_TOLERANCE_MS = 5 * 60 * 1000;

/** True when a machine id is a non-empty, bounded string. */
export function isValidMachineId(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_MACHINE_ID_LENGTH;
}

/** True when a fleet image reference is a non-empty, bounded string. */
// fallow-ignore-next-line unused-export
export function isValidFleetImage(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_FLEET_IMAGE_LENGTH;
}

/** True when a host creation time is a positive integer epoch time that is not ahead of `now`. */
// fallow-ignore-next-line unused-export
export function isValidFleetCreatedAt(value: number, now: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= now + FUTURE_CREATED_AT_TOLERANCE_MS;
}

// ─── Derived helpers ────────────────────────────────────────────────────────

/** Read a stored machine kind. An untyped row is a registered machine. */
export function normalizeMachineType(type: MachineType | undefined): MachineType {
  return type ?? 'registered';
}

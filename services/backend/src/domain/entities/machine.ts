/**
 * Machine entity — the machine-kind and fleet-state vocabulary.
 *
 * `chatroom_machines.type` is absent for a registered machine and `'ephemeral'`
 * for a machine that the host fleet mirrors. An untyped row always reads as
 * registered. The mirror never writes `registered` and never converts a row.
 *
 * `fleetState` belongs to ephemeral rows only. The host fleet is the source of
 * truth; the backend stores the state that the Machines card renders.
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

/** Fleet states the backend mirrors. The host fleet reports more; the card shows two. */
const EPHEMERAL_FLEET_STATES = ['running', 'stopped'] as const;

/** TS type of a mirrored fleet state. */
export type EphemeralFleetState = (typeof EPHEMERAL_FLEET_STATES)[number];

/** Convex validator for `chatroom_machines.fleetState`. */
export const ephemeralFleetStateValidator = v.union(...toLiteralValidators(EPHEMERAL_FLEET_STATES));

// ─── Derived helpers ────────────────────────────────────────────────────────

/** Read a stored machine kind. An untyped row is a registered machine. */
export function normalizeMachineType(type: MachineType | undefined): MachineType {
  return type ?? 'registered';
}

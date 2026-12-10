/**
 * Machine credential — the revocation vocabulary.
 *
 * A credential row keeps its revocation reason for audit, and the purge removes
 * the row with its machine. The stored value therefore has one closed set of
 * literals, so the schema validator and the TypeScript type cannot disagree.
 *
 * To add a reason, add it to the schema; the type and the Convex validator
 * update from it.
 *
 * @see docs/conventions/domain-models.md
 * @see memory/architecture/machine-management.md
 */

import { v } from 'convex/values';
import { z } from 'zod';

import { toLiteralValidators } from './_shared/v-literals-of';

// ─── Schema ─────────────────────────────────────────────────────────────────

/** Why a credential row was revoked. */
const machineCredentialRevocationReasonSchema = z.enum([
  'superseded',
  'machine-deleted',
  'host-session-revoked',
  'start-request-lost',
  'setup-timeout',
]);

// ─── Derived shapes ─────────────────────────────────────────────────────────

/** TS type of a credential revocation reason. */
export type MachineCredentialRevocationReason = z.infer<
  typeof machineCredentialRevocationReasonSchema
>;

/** Readonly tuple of every revocation reason. */
const MACHINE_CREDENTIAL_REVOCATION_REASONS = machineCredentialRevocationReasonSchema.options;

// ─── Convex validator ───────────────────────────────────────────────────────

/** Convex validator for `chatroom_machineCredentials.revokedReason`. */
export const machineCredentialRevocationReasonValidator = v.union(
  ...toLiteralValidators(MACHINE_CREDENTIAL_REVOCATION_REASONS)
);

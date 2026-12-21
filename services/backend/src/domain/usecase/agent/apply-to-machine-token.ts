/**
 * Apply to machine: the review token codec and the source digest.
 *
 * The token is the only client-supplied value the apply trusts for anything,
 * and it only detects staleness: the apply re-derives scope, entries, and
 * target eligibility from the database. The payload arrives as untrusted JSON,
 * so the Zod schema is the single source of truth for its shape and its type.
 */

import { z } from 'zod';

import { APPLY_TO_MACHINE_BUDGET } from './agent-operation-limits';
import { sha256Hex } from '../../entities/sha256';
import type { AssignmentToken } from '../team/active-team-structure';

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const assignmentTokenSchema: z.ZodType<AssignmentToken> = z.object({
  teamStructureId: z.string(),
  updatedAt: z.number(),
});

const applyToMachineReviewTargetSchema = z.object({
  chatroomId: z.string().min(1),
  workspaceId: z.string().min(1),
  team: assignmentTokenSchema.nullable(),
});

/** One reviewed chatroom, with the team and workspace the plan showed. */
export type ApplyToMachineReviewTarget = z.infer<typeof applyToMachineReviewTargetSchema>;

function hasUniqueChatroomIds(targets: readonly ApplyToMachineReviewTarget[]): boolean {
  return new Set(targets.map((target) => target.chatroomId)).size === targets.length;
}

const applyToMachineReviewPayloadSchema = z.object({
  v: z.literal(1),
  source: z.string().regex(HEX_SHA256),
  targets: z.array(applyToMachineReviewTargetSchema).refine(hasUniqueChatroomIds, {
    message: 'Duplicate chatroom id',
  }),
});

/** The reviewed plan summary that the client sends back on apply. */
export type ApplyToMachineReviewPayload = z.infer<typeof applyToMachineReviewPayloadSchema>;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): string | null {
  if (!BASE64URL.test(token) || token.length % 4 === 1) return null;
  const padded =
    token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function parsePayloadJson(token: string): unknown {
  const json = fromBase64Url(token);
  if (json === null) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Parses the token shape without the target-count cap.
 * The apply enforces that cap itself so it can report `AGENT_OPERATION_LIMIT`.
 */
export function parseApplyToMachineToken(token: string): ApplyToMachineReviewPayload | null {
  const parsed = applyToMachineReviewPayloadSchema.safeParse(parsePayloadJson(token));
  return parsed.success ? parsed.data : null;
}

/** Parses the token shape and rejects a token with more targets than the budget. */
// fallow-ignore-next-line unused-export
export function decodeApplyToMachineToken(token: string): ApplyToMachineReviewPayload | null {
  const payload = parseApplyToMachineToken(token);
  if (!payload) return null;
  if (payload.targets.length > APPLY_TO_MACHINE_BUDGET.targets) return null;
  return payload;
}

/** Encodes a reviewed plan summary into the token that the apply accepts. */
export function encodeApplyToMachineToken(payload: ApplyToMachineReviewPayload): string {
  return toBase64Url(JSON.stringify(payload));
}

/**
 * Digest of everything the plan showed the user about the source.
 * The apply recomputes it; a different digest means the source moved on.
 */
export async function applyToMachineSourceDigest(input: {
  chatroomId: string;
  workspaceId: string;
  machineId: string;
  team: AssignmentToken;
  entries: readonly { role: string; agentHarness: string; model: string }[];
}): Promise<string> {
  const canonical = {
    v: 1,
    chatroomId: input.chatroomId,
    workspaceId: input.workspaceId,
    machineId: input.machineId,
    team: {
      teamStructureId: input.team.teamStructureId,
      updatedAt: input.team.updatedAt,
    },
    entries: input.entries.map((entry) => ({
      role: entry.role,
      agentHarness: entry.agentHarness,
      model: entry.model.trim(),
    })),
  };
  return sha256Hex(JSON.stringify(canonical));
}

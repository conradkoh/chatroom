/**
 * The one rule for "which agent harnesses does this target offer".
 *
 * A breakout room runs the room image, so the image contract is authoritative there. Every other
 * chatroom uses the host machine's capability report.
 */
import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { BREAKOUT_SUPPORTED_HARNESSES } from '../../entities/breakout-room';

type Ctx = QueryCtx | MutationCtx;

export interface AgentHarnessAvailability {
  harnesses: readonly string[];
  source: 'breakout-image' | 'machine';
}

export async function resolveAgentHarnessAvailability(
  ctx: Ctx,
  input: { chatroomId: Id<'chatroom_rooms'>; machineId: string }
): Promise<AgentHarnessAvailability> {
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (chatroom?.breakoutParentId !== undefined) {
    return { harnesses: BREAKOUT_SUPPORTED_HARNESSES, source: 'breakout-image' };
  }
  return {
    harnesses: await readMachineAvailableHarnesses(ctx, input.machineId),
    source: 'machine',
  };
}

/** The host machine's own harness report; empty when the machine has not reported yet. */
export async function readMachineAvailableHarnesses(
  ctx: Ctx,
  machineId: string
): Promise<string[]> {
  const capabilities = await ctx.db
    .query('chatroom_machineCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return capabilities?.availableHarnesses ?? [];
}

/** Throws AGENT_CONFIG_HARNESS_UNAVAILABLE with the message the call sites already used. */
export async function assertAgentHarnessAvailable(
  ctx: Ctx,
  input: { chatroomId: Id<'chatroom_rooms'>; machineId: string; harness: string }
): Promise<void> {
  const { harnesses } = await resolveAgentHarnessAvailability(ctx, input);
  if (harnesses.some((candidate) => candidate === input.harness)) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.AGENT_CONFIG_HARNESS_UNAVAILABLE,
    message: `Agent harness '${input.harness}' is not available on this machine. Available: ${harnesses.join(', ') || 'none'}`,
  });
}

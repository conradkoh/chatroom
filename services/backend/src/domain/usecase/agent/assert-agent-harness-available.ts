/**
 * The one rule for "which agent harnesses does this target offer": the host machine's capability
 * report.
 */
import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { AgentHarness } from '../../entities/agent';

type Ctx = QueryCtx | MutationCtx;

/** Preloaded capability read so one operation validates every slot once. */
export interface HarnessAvailability {
  harnesses: readonly string[];
}

/** The host machine's own harness report; empty when the machine has not reported yet. */
export async function readMachineAvailableHarnesses(
  ctx: Ctx,
  machineId: string
): Promise<AgentHarness[]> {
  const capabilities = await ctx.db
    .query('chatroom_machineCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return capabilities?.availableHarnesses ?? [];
}

/** One harness-availability read per machine, shared by one bulk operation. */
export async function availabilityFor(
  ctx: Ctx,
  machineId: string,
  cache: Map<string, HarnessAvailability>
): Promise<HarnessAvailability> {
  const cached = cache.get(machineId);
  if (cached) return cached;
  const entry = { harnesses: await readMachineAvailableHarnesses(ctx, machineId) };
  cache.set(machineId, entry);
  return entry;
}

/** Throws AGENT_CONFIG_HARNESS_UNAVAILABLE with the message the call sites already used. */
export async function assertAgentHarnessAvailable(
  ctx: Ctx,
  input: { machineId: string; harness: string }
): Promise<void> {
  const harnesses = await readMachineAvailableHarnesses(ctx, input.machineId);
  if (harnesses.some((candidate) => candidate === input.harness)) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.AGENT_CONFIG_HARNESS_UNAVAILABLE,
    message: `Agent harness '${input.harness}' is not available on this machine. Available: ${harnesses.join(', ') || 'none'}`,
  });
}

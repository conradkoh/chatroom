import { ConvexError } from 'convex/values';

import { readMachineAvailableHarnesses } from './assert-agent-harness-available';
import { type AgentConfigTarget } from './resolve-agent-config-target';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  filterDirectHarnessOnlyHarnesses,
  filterMainRoomHarnesses,
  type AgentHarness,
} from '../../entities/agent';
import { getMachineHarnessModels } from '../machine/machine-available-models';

async function readModelsForHarness(
  ctx: QueryCtx,
  machineId: string,
  harness: string,
  capabilityModels: Record<string, string[]> | undefined
): Promise<string[]> {
  return (
    (await getMachineHarnessModels(ctx, machineId, harness)) ?? capabilityModels?.[harness] ?? []
  );
}

export interface AgentModelOptions {
  chatroomId: Id<'chatroom_rooms'>;
  teamId: string;
  role: string;
  machineId: string;
  workspaceId: Id<'chatroom_workspaces'>;
  workingDir: string;
  current: { agentHarness: string; model: string } | null;
  /** Harnesses the target offers for a main-room agent, after the main-room filter. */
  harnesses: { harness: string; models: string[]; isCurrent: boolean }[];
  /** Reported harnesses the machine installed for direct-harness sessions only. */
  directHarnessOnlyHarnesses: string[];
}

/** Read-only harness/model options for one role: the machine catalog plus the current config. */
// fallow-ignore-next-line complexity
export async function getAgentModelOptions(
  ctx: QueryCtx,
  input: {
    target: AgentConfigTarget;
    chatroomId: Id<'chatroom_rooms'>;
    harness?: string | undefined;
  }
): Promise<AgentModelOptions> {
  const { target } = input;
  const reportedHarnesses = await readMachineAvailableHarnesses(ctx, target.machineId);
  const availableHarnesses = filterMainRoomHarnesses(reportedHarnesses as AgentHarness[]);
  if (input.harness !== undefined && !availableHarnesses.some((c) => c === input.harness)) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.AGENT_CONFIG_HARNESS_UNAVAILABLE,
      message: `Agent harness '${input.harness}' is not available on this machine. Available: ${availableHarnesses.join(', ') || 'none'}`,
    });
  }
  // Keep the existing @deprecated capability fallback during the table transition.
  const capabilities = await ctx.db
    .query('chatroom_machineCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', target.machineId))
    .first();
  const current = target.previous
    ? { agentHarness: target.previous.agentHarness, model: target.previous.model }
    : null;
  return {
    chatroomId: input.chatroomId,
    teamId: target.teamId,
    role: target.role,
    machineId: target.machineId,
    workspaceId: target.workspace._id,
    workingDir: target.workingDir,
    current,
    harnesses: await Promise.all(
      availableHarnesses
        .filter((harness) => input.harness === undefined || harness === input.harness)
        .map(async (harness) => ({
          harness,
          models: await readModelsForHarness(
            ctx,
            target.machineId,
            harness,
            capabilities?.availableModels
          ),
          isCurrent: current?.agentHarness === harness,
        }))
    ),
    directHarnessOnlyHarnesses: filterDirectHarnessOnlyHarnesses(reportedHarnesses),
  };
}

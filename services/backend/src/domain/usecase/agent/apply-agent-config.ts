import { ConvexError } from 'convex/values';

import { requestAgentRestart } from './request-agent-restart';
import { type AgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
} from './resolve-workspace-agent-config';
import { saveAgentConfig } from './save-agent-config';
import { assertTeamSwitchStopComplete } from './team-switch-stop';
import { classifyWorkspaceRoleStatus } from './workspace-role-status';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode, type AgentHarness } from '../../entities/agent';
import { isRunnableRemoteTeamConfig } from '../../entities/agent-restart';

export interface ApplyAgentConfigInput {
  target: AgentConfigTarget;
  chatroomId: Id<'chatroom_rooms'>;
  /** Untyped on purpose: an unknown harness must yield a friendly AGENT_CONFIG_HARNESS_UNAVAILABLE */
  agentHarness: string;
  model: string;
  requestedBy: Id<'users'>;
  machine: Doc<'chatroom_machines'>;
  /**
   * A prevalidated plan from the reviewed favourite apply path (same mutation).
   * Direct callers omit it and get the same validation inline.
   */
  plan?: PrevalidatedApplyPlan | undefined;
  /** Pre-read status rows for the same chatroom in this mutation. Omit to read them here. */
  statusRows?: readonly Doc<'chatroom_agentRoleStatusReadModel'>[] | undefined;
}

export interface PrevalidatedApplyPlan {
  machine: Doc<'chatroom_machines'>;
  effective: {
    agentHarness: AgentHarness;
    model: string;
    machineId: string;
    workingDir: string;
  };
}

type ApplyAgentConfigOutcome = 'unchanged' | 'saved' | 'restarted';

export interface ApplyAgentConfigResult {
  role: string;
  outcome: ApplyAgentConfigOutcome;
  /** Projected status is online (starting|waiting|working|stopping) for this role in this workspace */
  running: boolean;
  previous: { agentHarness: string; model: string } | null;
  effective: {
    agentHarness: string;
    model: string;
    machineId: string;
    workingDir: string;
    workspaceId: Id<'chatroom_workspaces'>;
  };
  correlationId?: string | undefined;
}

/** The one text a blocked restart reports while a team-switch stop is outstanding. */
export const TEAM_STOP_PENDING_MESSAGE = 'A team switch is still stopping the previous agents';

/**
 * Why a conditional restart must not run now, or null when it may.
 *
 * A restart is a launch, so it waits for any outstanding team-switch stop, and
 * its saved snapshot must be complete enough to relaunch. Every reviewed apply
 * shares this rule so the two preflights cannot drift.
 */
export function blockedRestartReason(input: {
  stopPending: boolean;
  previous: Doc<'chatroom_agentLastSentLaunchRequests'>;
}): AgentConfigReason | null {
  if (input.stopPending) {
    return {
      code: 'team_stop_pending',
      message: TEAM_STOP_PENDING_MESSAGE,
    };
  }
  if (
    !isRunnableRemoteTeamConfig({
      type: input.previous.agentType,
      machineId: input.previous.machineId,
      agentHarness: input.previous.agentHarness,
      model: input.previous.model,
      workingDir: input.previous.workingDir,
    })
  ) {
    return {
      code: 'incomplete_saved_configuration',
      message: 'Saved launch configuration is incomplete',
    };
  }
  return null;
}

/**
 * Persists a role's harness and model and decides, in one transaction, whether a restart is needed.
 *
 * - unchanged: the saved configuration is valid and equals the request — nothing is written or queued.
 * - saved: changed (or the saved configuration is unusable) and not running.
 * - restarted: changed and running; exactly one `agent.restart` is enqueued.
 *
 * Install/model validation is the shared workspace resolver, so favourites, configured starts and
 * this direct surface agree on one rule.
 */
// fallow-ignore-next-line complexity
export async function applyAgentConfig(
  ctx: MutationCtx,
  input: ApplyAgentConfigInput
): Promise<ApplyAgentConfigResult> {
  const { target } = input;
  const plan = input.plan ?? (await validatePlan(ctx, input));
  const { effective } = plan;

  if (target.previous && target.previous.agentType !== 'remote') {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.AGENT_CONFIG_NOT_REMOTE,
      message: `Role ${target.role} is a custom agent; its harness and model cannot be set from here`,
    });
  }

  const previous = target.previous
    ? { agentHarness: target.previous.agentHarness, model: target.previous.model }
    : null;
  const running = input.statusRows
    ? isTargetRunningFromRows(input.statusRows, target)
    : await isTargetRunning(ctx, input.chatroomId, target);
  const base = {
    role: target.role,
    running,
    previous,
    effective: {
      agentHarness: effective.agentHarness,
      model: effective.model,
      machineId: target.machineId,
      workingDir: target.workingDir,
      workspaceId: target.workspace._id,
    },
  };

  const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
    target,
    requestedBy: input.requestedBy,
    machine: input.machine,
  });
  const unchanged =
    saved.usable &&
    previous !== null &&
    previous.agentHarness === effective.agentHarness &&
    previous.model.trim() === effective.model;
  if (unchanged) return { ...base, outcome: 'unchanged' };

  // Saved only: nothing to restart from (no previous config), or the agent is not running.
  if (!target.previous || !running) {
    await saveAgentConfig(ctx, {
      chatroomId: input.chatroomId,
      workspaceId: target.workspace._id,
      role: target.role,
      machineId: target.machineId,
      agentHarness: effective.agentHarness,
      model: effective.model,
      workingDir: target.workingDir,
      requestedBy: input.requestedBy,
    });
    return { ...base, outcome: 'saved' };
  }

  // Changed and running: a conditional restart is a launch, so it waits for any
  // outstanding team-switch stop to complete before writing.
  await assertTeamSwitchStopComplete(ctx, input.chatroomId);
  const restart = await requestAgentRestart(
    ctx,
    {
      chatroomId: input.chatroomId,
      workspaceId: target.workspace._id,
      role: target.role,
      requestedBy: input.requestedBy,
      request: {
        reason: AgentStartReasonCode.USER_RESTART,
        overrides: {
          machineId: target.machineId,
          agentHarness: effective.agentHarness,
          model: effective.model,
          workingDir: target.workingDir,
        },
      },
    },
    plan.machine
  );
  if (restart.status === 'skipped') throw new Error(`Cannot restart agent: ${restart.reason}`);
  return { ...base, outcome: 'restarted', correlationId: restart.correlationId };
}

/** Validate the requested configuration through the shared resolver. */
async function validatePlan(
  ctx: MutationCtx,
  input: ApplyAgentConfigInput
): Promise<PrevalidatedApplyPlan> {
  const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
    target: input.target,
    proposed: { agentHarness: input.agentHarness, model: input.model },
    requestedBy: input.requestedBy,
    machine: input.machine,
  });
  if (proposed.usable) return proposed;
  throw configError(proposed.reason);
}

function configError(reason: AgentConfigReason): Error {
  switch (reason.code) {
    case 'favourite_harness_unavailable':
      return new ConvexError<BackendError>({
        code: BACKEND_ERROR_CODES.AGENT_CONFIG_HARNESS_UNAVAILABLE,
        message: reason.message,
      });
    case 'favourite_model_unavailable':
      return new ConvexError<BackendError>({
        code: BACKEND_ERROR_CODES.AGENT_CONFIG_MODEL_UNAVAILABLE,
        message: reason.message,
      });
    case 'saved_machine_unregistered':
      return new ConvexError<BackendError>({
        code: BACKEND_ERROR_CODES.MACHINE_NOT_FOUND,
        message: reason.message,
      });
    default:
      return new Error(reason.message);
  }
}

/**
 * Running = online or stopping per the workspace-exact status row for this role
 * (daemon-authoritative projection). Shared with the reviewed apply preflight so
 * a conditional restart and its rejection use the identical predicate.
 *
 * The exact workspace row wins; a legacy row only qualifies on the same machine
 * and normalized directory, so an online row from another workspace cannot force
 * a restart. Stopping rows stay "running" exactly as before: a changed config
 * still queues the conditional restart rather than silently saving.
 */
export function isTargetRunningFromRows(
  statusRows: readonly Doc<'chatroom_agentRoleStatusReadModel'>[],
  target: AgentConfigTarget
): boolean {
  return (
    classifyWorkspaceRoleStatus({
      statusRows,
      role: target.role,
      workspaceId: target.workspace._id,
      machineId: target.machineId,
      workingDir: target.workingDir,
    }) !== null
  );
}

async function isTargetRunning(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  target: AgentConfigTarget
): Promise<boolean> {
  const statusRows = await ctx.db
    .query('chatroom_agentRoleStatusReadModel')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  return isTargetRunningFromRows(statusRows, target);
}

import { ConvexError } from 'convex/values';

import { type AgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
} from './resolve-workspace-agent-config';
import { saveAgentConfig } from './save-agent-config';
import { startAgent } from './start-agent';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode, type AgentHarness } from '../../entities/agent';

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

interface ApplyAgentConfigBase {
  role: string;
  effective: {
    agentHarness: string;
    model: string;
    machineId: string;
    workingDir: string;
    workspaceId: Id<'chatroom_workspaces'>;
  };
}

interface SavedLaunchConfig {
  agentHarness: string;
  model: string;
}

/**
 * One role's apply decision.
 *
 * - `unchanged`: the saved configuration is usable and equals the request.
 * - `saved`: there was no previous configuration to launch from.
 * - `requested`: the configuration changed; `commandId` names the appended start action.
 */
export type ApplyAgentConfigResult =
  | (ApplyAgentConfigBase & { outcome: 'unchanged'; previous: SavedLaunchConfig })
  | (ApplyAgentConfigBase & { outcome: 'saved'; previous: null })
  | (ApplyAgentConfigBase & {
      outcome: 'requested';
      previous: SavedLaunchConfig;
      commandId: Id<'chatroom_machineCommandInbox'>;
    });

/** The one text a blocked restart reports while a team-switch stop is outstanding. */
export const TEAM_STOP_PENDING_MESSAGE = 'A team switch is still stopping the previous agents';

/**
 * Persists a role's harness and model and appends the start action for the daemon.
 *
 * - unchanged: the saved configuration is valid and equals the request — nothing is written or queued.
 * - saved: no previous configuration could have launched; the configuration is written only.
 * - requested: changed; the configuration is saved and one start action is appended.
 *   The daemon decides no-op or restart from its local slot.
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

  const previousTarget = target.previous;
  const base = {
    role: target.role,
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
  if (previousTarget !== null) {
    const previous = {
      agentHarness: previousTarget.agentHarness,
      model: previousTarget.model,
    };
    if (
      saved.usable &&
      previous.agentHarness === effective.agentHarness &&
      previous.model.trim() === effective.model
    ) {
      return { ...base, outcome: 'unchanged', previous };
    }
  }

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

  // No previous configuration can have launched a remote process. A changed
  // saved configuration appends one start action; the daemon decides no-op or
  // restart from its local slot.
  if (previousTarget === null) return { ...base, outcome: 'saved', previous: null };

  const started = await startAgent(
    ctx,
    {
      machineId: target.machineId,
      chatroomId: input.chatroomId,
      workspaceId: target.workspace._id,
      role: target.role,
      userId: input.requestedBy,
      model: effective.model,
      agentHarness: effective.agentHarness,
      workingDir: target.workingDir,
      reason: AgentStartReasonCode.USER_RESTART,
      wantResume: previousTarget.wantResume,
      configurationSource: 'saved',
    },
    plan.machine
  );
  return {
    ...base,
    outcome: 'requested',
    previous: { agentHarness: previousTarget.agentHarness, model: previousTarget.model },
    commandId: started.commandId,
  };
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

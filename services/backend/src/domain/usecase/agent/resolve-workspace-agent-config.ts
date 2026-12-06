/**
 * The one server-side resolver for a workspace role's saved and proposed agent
 * configuration.
 *
 * Preview, confirmation, configured start and the explicit apply surface all
 * ask this module the same question instead of re-deriving snapshot/ownership/
 * workspace/capability rules: "can this workspace role be configured, and with
 * what?"
 *
 * Both entry points are strictly read-only. They never write, never read
 * liveness and never touch favourites.
 */

import { resolveAgentHarnessAvailability } from './assert-agent-harness-available';
import type { AgentConfigTarget } from './resolve-agent-config-target';
import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isAgentHarness, type AgentHarness } from '../../entities/agent';
import { assertBreakoutAgentTarget } from '../breakout/assert-breakout-agent-target';
import { getMachineAvailableModels } from '../machine/machine-available-models';

type DbCtx = QueryCtx | MutationCtx;

/** A machine's model catalogue: harness → model ids. `null` means "none stored". */
export type MachineModelCatalogue = Record<string, string[]> | null;

/** Backend-owned reasons a workspace role cannot be configured or started. */
export type AgentConfigReasonCode =
  | 'no_saved_configuration'
  | 'incomplete_saved_configuration'
  | 'saved_machine_unregistered'
  | 'saved_machine_not_owned'
  | 'saved_workspace_mismatch'
  | 'saved_harness_unavailable'
  | 'inactive_workspace'
  | 'role_not_in_team'
  | 'custom_agent'
  | 'no_favourite'
  | 'favourite_harness_unavailable'
  | 'favourite_model_unavailable'
  | 'favourite_invalid'
  | 'favourite_changed'
  | 'configuration_changed'
  | 'workspace_machine_unavailable'
  | 'already_online'
  | 'stopping'
  | 'team_stop_pending';

/** A typed, backend-owned explanation the UI can render verbatim. */
export interface AgentConfigReason {
  code: AgentConfigReasonCode;
  message: string;
}

export type SavedWorkspaceConfig =
  | { usable: true; target: AgentConfigTarget; machine: Doc<'chatroom_machines'> }
  | { usable: false; target: AgentConfigTarget; reason: AgentConfigReason };

/**
 * A reviewed favourite: the same vocabulary as the stored favourite schema.
 * Model is compared trimmed.
 */
export interface FavoriteConfig {
  agentHarness: AgentHarness;
  model: string;
}

/**
 * Free-form input for the manual config surface. Kept separate from
 * `FavoriteConfig` so an unknown harness can still yield a friendly backend
 * reason instead of a type-level rejection.
 */
export interface ProposedAgentConfigInput {
  agentHarness: string;
  model: string;
}

export type ProposedWorkspaceConfig =
  | {
      usable: true;
      machine: Doc<'chatroom_machines'>;
      effective: {
        agentHarness: AgentHarness;
        model: string;
        machineId: string;
        workingDir: string;
      };
    }
  | { usable: false; reason: AgentConfigReason };

/** Preloaded capability read so one operation validates every slot once. */
export interface HarnessAvailability {
  harnesses: readonly string[];
}

export interface ResolveSavedWorkspaceConfigInput {
  target: AgentConfigTarget;
  requestedBy: Id<'users'>;
  /** Preloaded registered machine for `target.machineId`; `null` means "not found". */
  machine?: Doc<'chatroom_machines'> | null | undefined;
  /** Preloaded harness availability for the target machine. */
  availability?: HarnessAvailability | undefined;
}

/** The saved snapshot's own reason messages, preserved from the existing start path. */
const MESSAGES = {
  no_saved_configuration: 'No saved launch configuration',
  incomplete_saved_configuration: 'Saved launch configuration is incomplete',
  saved_machine_unregistered: 'Saved machine is no longer registered',
  saved_machine_not_owned: 'Saved machine is not owned by the requester',
  saved_workspace_mismatch: 'Saved launch configuration is not for the active workspace',
  saved_harness_unavailable: 'Saved agent harness is no longer installed on this machine',
  custom_agent: 'This role runs a custom agent; its saved configuration cannot be changed here',
} as const;

function agentConfigReason(code: AgentConfigReasonCode, message: string): AgentConfigReason {
  return { code, message };
}

/**
 * Whether the target's saved snapshot is a complete, owned, installed,
 * workspace-matching remote configuration. The returned `target.previous` is
 * narrowed to a non-null complete snapshot when usable.
 *
 * Saved startability deliberately does not require a fresh model catalogue:
 * this preserves every existing configured start.
 */
// fallow-ignore-next-line complexity
export async function resolveSavedWorkspaceAgentConfig(
  ctx: DbCtx,
  input: ResolveSavedWorkspaceConfigInput
): Promise<SavedWorkspaceConfig> {
  const { target } = input;
  const previous = target.previous;
  if (!previous) {
    return unusable(target, 'no_saved_configuration');
  }
  // A custom-agent snapshot is protected: remote flows must never rewrite it.
  if (previous.agentType !== 'remote') {
    return unusable(target, 'custom_agent');
  }
  if (
    !previous.machineId?.trim() ||
    !previous.agentHarness ||
    !previous.model?.trim() ||
    !previous.workingDir?.trim()
  ) {
    return unusable(target, 'incomplete_saved_configuration');
  }

  // The preloaded machine describes the workspace's machine. A snapshot that
  // points at another machine must be judged against that machine, never
  // assumed equivalent to the workspace's.
  const machine =
    previous.machineId === target.machineId && input.machine !== undefined
      ? input.machine
      : await findMachine(ctx, previous.machineId);
  if (!machine) return unusable(target, 'saved_machine_unregistered');
  if (machine.userId !== input.requestedBy) return unusable(target, 'saved_machine_not_owned');
  if (
    previous.machineId !== target.machineId ||
    normalizeWorkingDir(previous.workingDir) !== normalizeWorkingDir(target.workingDir)
  ) {
    return unusable(target, 'saved_workspace_mismatch');
  }

  const availability =
    input.availability ??
    (await resolveAgentHarnessAvailability(ctx, {
      chatroomId: target.chatroomId,
      machineId: target.machineId,
    }));
  if (!availability.harnesses.includes(previous.agentHarness)) {
    return unusable(target, 'saved_harness_unavailable');
  }

  return { usable: true, target, machine };
}

/**
 * Validates a *new* favourite candidate against the common apply-config rules:
 * registered + owned machine, installed harness, non-empty model and — when the
 * machine's catalogue is non-empty — a supported model. The effective path is
 * always the workspace's own path.
 */
// fallow-ignore-next-line complexity
export async function validateProposedWorkspaceAgentConfig(
  ctx: DbCtx,
  input: {
    target: AgentConfigTarget;
    proposed: ProposedAgentConfigInput;
    requestedBy: Id<'users'>;
    machine?: Doc<'chatroom_machines'> | null | undefined;
    availability?: HarnessAvailability | undefined;
    /** Preloaded catalogue for `target.machineId`. `undefined` means "read it here". */
    availableModels?: MachineModelCatalogue | undefined;
  }
): Promise<ProposedWorkspaceConfig> {
  const { target } = input;
  const machine =
    input.machine === undefined ? await findMachine(ctx, target.machineId) : input.machine;
  if (!machine) {
    return proposedFailure(
      'saved_machine_unregistered',
      `Machine ${target.machineId} is not registered`
    );
  }
  if (machine.userId !== input.requestedBy) {
    return proposedFailure(
      'saved_machine_not_owned',
      `Machine ${machine.alias ?? machine.hostname} is not owned by the requester`
    );
  }
  const harness = input.proposed.agentHarness;
  if (!harness) return proposedFailure('favourite_invalid', 'The favourite has no harness');
  if (!isAgentHarness(harness))
    return proposedFailure('favourite_invalid', `Unknown agent harness '${harness}'`);

  const availability =
    input.availability ??
    (await resolveAgentHarnessAvailability(ctx, {
      chatroomId: target.chatroomId,
      machineId: target.machineId,
    }));
  if (!availability.harnesses.includes(harness)) {
    return proposedFailure(
      'favourite_harness_unavailable',
      `Agent harness '${harness}' is not available on this machine`
    );
  }

  const model = input.proposed.model.trim();
  if (!model) return proposedFailure('favourite_invalid', 'The favourite has no model');

  // Breakout rooms pin machine, directory and credential; reuse the one guard.
  try {
    await assertBreakoutAgentTarget(ctx, {
      chatroomId: target.chatroomId,
      machineId: target.machineId,
      agentHarness: harness,
      workingDir: target.workingDir,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return proposedFailure('favourite_invalid', message);
  }

  const available =
    input.availableModels !== undefined
      ? input.availableModels
      : ((await readAvailableModels(ctx, target.machineId)) ?? null);
  const models = available?.[harness];
  if (models && models.length > 0 && !models.includes(model)) {
    return proposedFailure(
      'favourite_model_unavailable',
      `Model '${model}' is not available for ${harness} on this machine`
    );
  }

  return {
    usable: true,
    machine,
    effective: {
      agentHarness: harness,
      model,
      machineId: target.machineId,
      workingDir: target.workingDir,
    },
  };
}

/**
 * Convenience wrapper for the favourite plan: resolve the saved snapshot and
 * (only when the favourite exists) validate the candidate in one call.
 */
export async function resolveWorkspaceAgentConfig(
  ctx: DbCtx,
  input: ResolveSavedWorkspaceConfigInput & {
    favourite?: FavoriteConfig | null;
    availability?: HarnessAvailability | undefined;
    /** Preloaded catalogue for `target.machineId`. `undefined` means "read it here". */
    availableModels?: MachineModelCatalogue | undefined;
  }
): Promise<{ saved: SavedWorkspaceConfig; proposed: ProposedWorkspaceConfig | null }> {
  const saved = await resolveSavedWorkspaceAgentConfig(ctx, input);
  if (!input.favourite) return { saved, proposed: null };
  const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
    target: input.target,
    proposed: input.favourite,
    requestedBy: input.requestedBy,
    machine: input.machine,
    availability: input.availability,
    availableModels: input.availableModels,
  });
  return { saved, proposed };
}

function unusable(target: AgentConfigTarget, code: keyof typeof MESSAGES): SavedWorkspaceConfig {
  return { usable: false, target, reason: agentConfigReason(code, MESSAGES[code]) };
}

function proposedFailure(code: AgentConfigReasonCode, message: string): ProposedWorkspaceConfig {
  return { usable: false, reason: agentConfigReason(code, message) };
}

async function findMachine(
  ctx: DbCtx,
  machineId: string
): Promise<Doc<'chatroom_machines'> | null> {
  return (
    (await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()) ?? null
  );
}

/** The discovered catalogue, with the deprecated capability list as the fallback. */
export async function readAvailableModels(
  ctx: DbCtx,
  machineId: string
): Promise<Record<string, string[]> | undefined> {
  const discovered = await getMachineAvailableModels(ctx, machineId);
  if (discovered) return discovered;
  const capabilities = await ctx.db
    .query('chatroom_machineCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return capabilities?.availableModels;
}

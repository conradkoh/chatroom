/**
 * Use Case: Start Agent
 *
 * Encapsulates the complete logic for starting an agent on a machine:
 *   1. Machine harness availability check
 *   2. Desired agent config upsert for explicit user starts
 *   3. Command record dispatch
 *
 * All required config values (model, agentHarness, workingDir) must be
 * resolved by the caller before invoking this use case. This ensures the
 * use case is a pure "write what you mean" operation — whatever is passed
 * in is exactly what gets stored and dispatched.
 *
 * Accepts a Convex MutationCtx as first parameter so it can be called from
 * any mutation handler without being coupled to a specific Convex wrapper.
 */

import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import { assertAgentHarnessAvailable } from './assert-agent-harness-available';
import { assertWorkspaceBelongsToAgentRequest } from './assert-workspace-belongs-to-agent-request';
import {
  recordLastSentLaunchRequest,
  upsertLastSentLaunchRequest,
} from './record-last-sent-launch-request';
import { resolveDefaultWantResume } from './resolve-default-want-resume';
import { assertTeamSwitchStopComplete } from './team-switch-stop';
import { normalizeWorkingDir } from './workspace-match';
import { ensureWorkspaceAgentConfigInboxEvent } from './write-workspace-agent-config-inbox-event';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { AgentHarness, AgentStartReason } from '../../entities/agent';
import type { MachineCommandPayload } from '../../entities/machine-command';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';
import { resolveActiveTeam } from '../team/active-team-structure';

// ─── Types ───────────────────────────────────────────────────────────────────

/** Input parameters for starting an agent. All config values are pre-resolved. */
export interface StartAgentInput {
  /** The machine to start the agent on. */
  machineId: string;
  /** The chatroom containing the agent. */
  chatroomId: Id<'chatroom_rooms'>;
  /** Workspace owning this launch configuration, when workspace-scoped. */
  workspaceId?: Id<'chatroom_workspaces'> | undefined;
  /** The role of the agent (e.g. "builder", "reviewer"). */
  role: string;
  /** The user dispatching the start (must own the machine). */
  userId: Id<'users'>;

  // ── Required config (must be resolved by caller) ──────────────────────

  /** AI model to use (e.g. "anthropic/claude-sonnet-4"). */
  model: string;
  /** Agent harness to use (e.g. 'opencode-sdk'). */
  agentHarness: AgentHarness;
  /** Working directory on the machine (absolute path). */
  workingDir: string;

  /**
   * Human-readable reason for this start command.
   * Stored in the command record and logged by the daemon to aid tracing.
   * Examples: 'user.start', 'user.restart', 'platform.task_monitor_nudge'
   */
  reason: AgentStartReason;
  /**
   * When true, resume-capable harnesses try to continue from the daemon's last
   * session. For user starts this is runtime-only and is not persisted.
   */
  /**
   * Runtime-only resume flag. For configured starts the caller passes the saved
   * snapshot's own value so a launch never rewrites it.
   */
  wantResume?: boolean | undefined;
  /**
   * `'saved'` starts from an existing launch snapshot: the snapshot is not
   * rewritten and only a changed effective configuration publishes a config
   * inbox sync event. Manual starts keep their snapshot-publishing semantics.
   */
  configurationSource?: 'saved' | undefined;
  /**
   * Preloaded live pending/processing command rows for the target machines. The
   * bulk start path already bounded them once; reusing them means an overflow
   * can never masquerade as "no dedup match".
   */
  dedupCandidates?: readonly Doc<'chatroom_machineCommandInbox'>[] | undefined;
}

/** Successful result of a start-agent operation. */
export interface StartAgentResult {
  /** The agent harness used. */
  agentHarness: AgentHarness;
  /** The model used. */
  model: string;
  /** The working directory used. */
  workingDir: string;
  /** The queued command, including an equivalent pending/processing command on dedup. */
  commandId: Id<'chatroom_machineCommandInbox'>;
  /** True when an equivalent pending/processing command already covered this request. */
  deduplicated: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
function isEquivalentStartCommand(
  command: Doc<'chatroom_machineCommandInbox'>['command'],
  input: Pick<StartAgentInput, 'chatroomId' | 'role' | 'agentHarness' | 'model' | 'workingDir'> & {
    wantResume: boolean;
  }
): boolean {
  return (
    command.type === 'agent.requestStart' &&
    command.chatroomId === input.chatroomId &&
    command.role.trim().toLowerCase() === input.role.trim().toLowerCase() &&
    command.agentHarness === input.agentHarness &&
    command.model.trim() === input.model.trim() &&
    normalizeWorkingDir(command.workingDir) === normalizeWorkingDir(input.workingDir) &&
    command.wantResume === input.wantResume
  );
}

/**
 * Convex-side request deduplication. This is only an enqueue optimization;
 * daemon slot state remains authoritative for whether a process is started.
 */
async function findEquivalentPendingStart(
  ctx: MutationCtx,
  input: Pick<
    StartAgentInput,
    'machineId' | 'chatroomId' | 'role' | 'agentHarness' | 'model' | 'workingDir'
  > & { wantResume: boolean; dedupCandidates?: readonly Doc<'chatroom_machineCommandInbox'>[] }
): Promise<Doc<'chatroom_machineCommandInbox'> | null> {
  // The bulk path passes rows already bounded once by the shared command
  // budget; filtering them cannot mistake an overflow for no match. Direct
  // callers fall back to their own read.
  if (input.dedupCandidates) {
    return (
      input.dedupCandidates.find(
        (row) =>
          row.machineId === input.machineId &&
          (row.status === 'pending' || row.status === 'processing') &&
          isEquivalentStartCommand(row.command, input)
      ) ?? null
    );
  }
  // Only live commands can satisfy a new request: the daemon inbox skips an
  // ordinary pending row whose deadline has passed, so citing it would report
  // an accepted start that never runs.
  const now = Date.now();
  for (const status of ['pending', 'processing'] as const) {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', input.machineId).eq('status', status).gt('deadline', now)
      )
      .take(AGENT_OPERATION_BUDGET.commands);
    const match = rows.find((row) => isEquivalentStartCommand(row.command, input));
    if (match) return match;
  }
  return null;
}

// ─── Use Case ────────────────────────────────────────────────────────────────

/**
 * Start an agent by snapshotting the submitted request and dispatching a
 * self-contained start-agent command to the machine daemon.
 *
 * The daemon owns the resulting lifecycle. Convex does not mark the agent as
 * running until a daemon observation is received.
 *
 * @param ctx - Convex mutation context (provides db access)
 * @param input - The start parameters (all config values pre-resolved)
 * @param machine - The machine document (pre-fetched by caller for ownership check)
 * @returns The command ID and config used
 * @throws If the harness is not available on the machine
 */
// fallow-ignore-next-line complexity
export async function startAgent(
  ctx: MutationCtx,
  input: StartAgentInput,
  machine: Doc<'chatroom_machines'>
): Promise<StartAgentResult> {
  const {
    machineId,
    chatroomId,
    workspaceId,
    role,
    model,
    agentHarness,
    workingDir,
    reason,
    wantResume,
  } = input;

  if (!model.trim() || !workingDir.trim()) {
    throw new Error('Agent model and working directory are required');
  }

  if (workspaceId) {
    await assertWorkspaceBelongsToAgentRequest(ctx, {
      workspaceId,
      chatroomId,
      machineId,
      workingDir,
      kind: 'start',
    });
  }

  // ── Step 1: Verify the target offers this harness ─────────────────────
  await assertAgentHarnessAvailable(ctx, {
    machineId: machine.machineId,
    harness: agentHarness,
  });

  // ── Step 2: Resolve request-only defaults ────────────────────────────

  const resolved = await resolveActiveTeam(ctx, chatroomId);
  const structure = resolved?.structure ?? null;
  const resolvedWantResume =
    wantResume ?? (structure ? resolveDefaultWantResume(structure.teamId, role) : false);

  // ── Step 3: Write the self-contained agent.requestStart command ───────

  const now = Date.now();

  const startCommand: Extract<MachineCommandPayload, { type: 'agent.requestStart' }> = {
    type: 'agent.requestStart',
    requestId: crypto.randomUUID(),
    chatroomId,
    role,
    agentHarness,
    model,
    workingDir,
    reason,
    wantResume: resolvedWantResume,
  };

  // Check the switch barrier before the pending-dedup short circuit: a queued
  // equivalent start must not absorb a start request across a switch.
  await assertTeamSwitchStopComplete(ctx, chatroomId);
  const equivalent = await findEquivalentPendingStart(ctx, {
    machineId,
    chatroomId,
    role,
    agentHarness,
    model,
    workingDir,
    wantResume: resolvedWantResume,
    ...(input.dedupCandidates === undefined ? {} : { dedupCandidates: input.dedupCandidates }),
  });
  if (equivalent) {
    return {
      agentHarness,
      model,
      workingDir,
      commandId: equivalent._id,
      deduplicated: true,
    };
  }

  const commandId = await enqueueMachineCommand(ctx, {
    machineId,
    now,
    command: startCommand,
  });

  if (input.configurationSource === 'saved') {
    // Starting from an existing snapshot never rewrites it. The daemon cache is
    // refreshed only when the last published configuration differs.
    if (workspaceId) {
      await ensureWorkspaceAgentConfigInboxEvent(ctx, {
        machineId,
        chatroomId,
        role,
        agentHarness,
        model,
        workingDir,
      });
    }
    // Every start must leave a fan-out target for a pending task. The saved
    // start writes the launch request when it is missing and keeps an existing
    // snapshot's request metadata unchanged.
    if (!structure) throw new Error(`Chatroom ${chatroomId} has no team structure`);
    await upsertLastSentLaunchRequest(
      ctx,
      {
        requestId: startCommand.requestId,
        commandId: commandId.toString(),
        chatroomId,
        workspaceId,
        teamStructureId: structure.teamStructureId,
        role,
        agentType: 'remote',
        machineId,
        agentHarness,
        model,
        workingDir,
        reason,
        wantResume: resolvedWantResume,
        requestedBy: input.userId,
        requestedAt: now,
      },
      { preserveExisting: true }
    );
    return {
      agentHarness,
      model,
      workingDir,
      commandId,
      deduplicated: false,
    };
  }

  const isWebappLaunchRequest =
    reason === 'user.start' || reason === 'user.restart' || reason === 'user.manual_spawn';
  if (isWebappLaunchRequest) {
    if (!structure) throw new Error(`Chatroom ${chatroomId} has no team structure`);

    await recordLastSentLaunchRequest(ctx, {
      requestId: startCommand.requestId,
      commandId: commandId.toString(),
      chatroomId,
      workspaceId,
      teamStructureId: structure.teamStructureId,
      role,
      agentType: 'remote',
      machineId,
      agentHarness,
      model,
      workingDir,
      reason,
      wantResume: resolvedWantResume,
      requestedBy: input.userId,
      requestedAt: now,
    });
  }
  return {
    agentHarness,
    model,
    workingDir,
    commandId,
    deduplicated: false,
  };
}

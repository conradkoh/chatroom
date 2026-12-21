/**
 * Restart orchestrator — resets one agent, spawns it, awaits its harness session, then delivers
 * the pending work.
 *
 * The orchestrator reads ports for the serialized agent lifecycle, the backend role state, the
 * audit trail, and native delivery. One `RestartOrchestratorInFlight` instance is created by the
 * composition root so concurrent restarts of one role do not race.
 */

import { isTeamAgentRole } from '../entities/execution-kind.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import type { NativeDeliveryPort } from './request-restart-agent.js';

/** Phases one restart reports, in order. */
export type RestartPhase =
  | 'reset'
  | 'spawn'
  | 'await_session'
  | 'ready'
  | 'deliver'
  | 'completed'
  | 'failed';

export interface RestartOrchestratorEvent {
  chatroomId: string;
  role: string;
  agentHarness: string;
  model: string;
  workingDir: string;
  correlationId: string;
  wantResume: boolean;
}

/** Start input the lifecycle port accepts. The port supplies the wire start reason. */
export interface RestartStartAgentInput {
  chatroomId: string;
  role: string;
  agentHarness: string;
  model: string;
  workingDir: string;
  wantResume: boolean;
}

/** Stop input the lifecycle port accepts. The port supplies the wire stop reason. */
export interface RestartStopAgentInput {
  chatroomId: string;
  role: string;
  pid: number;
  workingDir: string;
}

/** Serialized lifecycle operations for one agent key. */
export interface RestartLifecyclePort {
  /** Admission check; a refusal leaves the live agent running. */
  probeStart(
    input: RestartStartAgentInput,
    options: { timeoutMs: number }
  ): Promise<{ ok: boolean; result?: { error?: string | undefined } | undefined }>;
  /** Spawns the agent under the agent key's serialized section. */
  startAgent(
    input: RestartStartAgentInput,
    options: { timeoutMs: number }
  ): Promise<{ success: boolean; pid?: number | undefined; error?: string | undefined }>;
  /** Stops one refused, timed-out, or dead pid. */
  stopAgent(input: RestartStopAgentInput, options: { timeoutMs: number }): Promise<unknown>;
}

/** Slot facts the restart path reads. */
export interface RestartAgentSlotPort {
  /** Harness session id of the role's live slot, when the slot has one. */
  harnessSessionId(chatroomId: string, role: string, workingDir: string): string | undefined;
  /** Whether a spawned pid is still a live OS process. Slot state can lag a dead process. */
  isProcessPidAlive(pid: number): boolean;
}

/** Audit port: one event per restart phase and one completion event. */
export interface RestartAuditPort {
  phase(input: {
    chatroomId: string;
    role: string;
    correlationId: string;
    phase: RestartPhase;
    detail?: string | undefined;
  }): Promise<void>;
  completed(input: {
    chatroomId: string;
    role: string;
    correlationId: string;
    deliveredTaskIds: readonly string[];
  }): Promise<void>;
}

/** Backend role-state writes the reset and ready steps make. */
export interface RestartRoleStatePort {
  /** Records the role's stop intent in the backend. */
  stopRole(input: { chatroomId: string; role: string }): Promise<unknown>;
  /** Marks a team role as back to native waiting after its agent is ready. */
  markNativeWaiting(input: { chatroomId: string; role: string }): Promise<unknown>;
}

/** Per-(chatroomId, role) in-flight registry for the restart orchestrator. */
export interface RestartOrchestratorInFlight {
  mark(chatroomId: string, role: string, correlationId: string): void;
  clear(chatroomId: string, role: string, correlationId?: string): void;
  isInFlight(chatroomId: string, role: string): boolean;
}

export interface RestartOrchestratorDeps {
  agentMgr: RestartAgentSlotPort;
  lifecycle: RestartLifecyclePort;
  audit: RestartAuditPort;
  roleState: RestartRoleStatePort;
  nativeDelivery: Pick<NativeDeliveryPort, 'stopRole' | 'reconcileAfterAgentRestart'>;
  inFlight: RestartOrchestratorInFlight;
  /** Operation and session-readiness timeouts; the composition root supplies the constants. */
  timeouts: { lifecycleMs: number; harnessSessionReadyMs: number };
  now?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Poll interval while the orchestrator waits for a harness session id. */
  pollIntervalMs?: number | undefined;
  warn?: ((message: string) => void) | undefined;
}

function roleKey(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}`;
}

/** Creates one in-flight registry for the restart orchestrator. */
export function createRestartOrchestratorInFlight(): RestartOrchestratorInFlight {
  const inFlight = new Map<string, string>(); // roleKey → correlationId

  return {
    mark(chatroomId, role, correlationId) {
      inFlight.set(roleKey(chatroomId, role), correlationId);
    },
    clear(chatroomId, role, correlationId) {
      const key = roleKey(chatroomId, role);
      if (correlationId !== undefined && inFlight.get(key) !== correlationId) return;
      inFlight.delete(key);
    },
    isInFlight(chatroomId, role) {
      return inFlight.has(roleKey(chatroomId, role));
    },
  };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function emitPhase(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent,
  phase: RestartPhase,
  detail?: string
): Promise<void> {
  await deps.audit.phase({
    chatroomId: event.chatroomId,
    role: event.role,
    correlationId: event.correlationId,
    phase,
    detail,
  });
}

async function waitForHarnessSessionId(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<string | null> {
  const { agentMgr } = deps;
  const initial = agentMgr.harnessSessionId(event.chatroomId, event.role, event.workingDir);
  if (initial) {
    return initial;
  }

  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const pollIntervalMs = deps.pollIntervalMs ?? 100;
  const deadline = now() + deps.timeouts.harnessSessionReadyMs;
  while (now() < deadline) {
    const harnessSessionId = agentMgr.harnessSessionId(
      event.chatroomId,
      event.role,
      event.workingDir
    );
    if (harnessSessionId) {
      return harnessSessionId;
    }
    await sleep(pollIntervalMs);
  }

  return null;
}

async function forceNativeWaiting(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<void> {
  if (!isTeamAgentRole(event.role)) return;
  await deps.roleState.markNativeWaiting({ chatroomId: event.chatroomId, role: event.role });
}

/** Stops a spawned agent that never became ready, so its dead pid cannot be delivered to. */
async function stopUnreadyAgent(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent,
  pid: number
): Promise<void> {
  await deps.lifecycle.stopAgent(
    {
      chatroomId: event.chatroomId,
      role: event.role,
      pid,
      workingDir: event.workingDir,
    },
    { timeoutMs: deps.timeouts.harnessSessionReadyMs }
  );
}

// fallow-ignore-next-line complexity
export async function runRestartOrchestrator(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<void> {
  const { chatroomId, role } = event;
  const warn = deps.warn ?? console.warn;

  deps.inFlight.mark(chatroomId, role, event.correlationId);
  try {
    const startInput: RestartStartAgentInput = {
      chatroomId,
      role,
      agentHarness: event.agentHarness,
      model: event.model,
      workingDir: event.workingDir,
      wantResume: event.wantResume,
    };
    const serialized = { timeoutMs: deps.timeouts.lifecycleMs };

    // Admission is checked before the role-scoped stop so a refusal leaves the
    // live agent running.
    const probe = await deps.lifecycle.probeStart(startInput, serialized);
    if (!probe.ok) {
      await emitPhase(deps, event, 'failed', probe.result?.error ?? 'start rejected');
      return;
    }

    await deps.nativeDelivery.stopRole({
      chatroomId,
      role,
      reason: 'user.restart',
      mode: 'explicit',
    });
    await deps.roleState.stopRole({ chatroomId, role });
    await emitPhase(deps, event, 'reset');
    await emitPhase(deps, event, 'spawn');
    const spawnResult = await deps.lifecycle.startAgent(startInput, serialized);

    if (!spawnResult.success || !spawnResult.pid) {
      await emitPhase(deps, event, 'failed', spawnResult.error ?? 'spawn failed');
      return;
    }

    await emitPhase(deps, event, 'await_session');
    const harnessSessionId = await waitForHarnessSessionId(deps, event);
    if (!harnessSessionId) {
      await stopUnreadyAgent(deps, event, spawnResult.pid);
      await emitPhase(deps, event, 'failed', 'harnessSessionId timeout');
      return;
    }

    // A slot can expose a harness session id from a process that already exited.
    // Reporting ready, deliver and completed for a dead process shows the user a
    // successful restart while the role is offline.
    if (!deps.agentMgr.isProcessPidAlive(spawnResult.pid)) {
      // Reclaim the stale slot exactly as the session-id timeout branch does:
      // stopping the dead pid clears the persisted pid and the in-memory slot, so a
      // later native-delivery acquire cannot hand this dead pid to the injector.
      await stopUnreadyAgent(deps, event, spawnResult.pid);
      await emitPhase(deps, event, 'failed', 'process exited before ready');
      return;
    }

    await forceNativeWaiting(deps, event);
    await emitPhase(deps, event, 'ready');

    await emitPhase(deps, event, 'deliver');
    // The restart request owns the config for this delivery pass. The agent
    // config registry is fed by a separate inbox and can still hold the config
    // the user replaced.
    const deliveredTaskIds = await deps.nativeDelivery.reconcileAfterAgentRestart({
      chatroomId,
      role,
      agentConfigOverride: {
        agentHarness: event.agentHarness,
        model: event.model,
        workingDir: event.workingDir,
      },
    });

    await emitPhase(deps, event, 'completed');
    await deps.audit.completed({
      chatroomId: event.chatroomId,
      role: event.role,
      correlationId: event.correlationId,
      deliveredTaskIds,
    });
  } catch (err) {
    warn(`[RestartOrchestrator] failed for ${role}@${chatroomId}: ${getErrorMessage(err)}`);
    await emitPhase(deps, event, 'failed', getErrorMessage(err));
  } finally {
    deps.inFlight.clear(chatroomId, role, event.correlationId);
  }
}

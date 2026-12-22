// fallow-ignore-file complexity code-duplication

/**
 * AgentProcessManager — single authority for agent lifecycle management.
 *
 * Owns all state transitions, PID tracking, process spawning/killing,
 * rate limiting, and backend event emission.
 *
 * The class is a facade over four focused modules:
 * - `AgentSlotRegistry` — the slot mirror, stop intent, serialized operation
 *   tails, and the subscriber sets.
 * - `AgentProcessSpawn` — start admission, authorization, spawn, and callbacks.
 * - `AgentProcessExit` — exit handling, turn-end resolution, exit audit retry,
 *   and the liveness sweep.
 * - `AgentProcessStop` — stop discovery, confirmed stop, stuck-stop clear, and
 *   reset.
 *
 * State model per (chatroomId, role, workingDir):
 *   idle → spawning → running → idle (on exit)
 *                  ↘ idle (on failure)
 *   running → stopping → idle (on stop)
 */

import { AGENT_LIVENESS_SWEEP_INTERVAL_MS, AgentProcessExit } from './agent-process-exit.js';
import { AgentProcessSpawn } from './agent-process-spawn.js';
import { AgentProcessStop } from './agent-process-stop.js';
import {
  AgentSlotRegistry,
  type AgentProcessManagerDeps,
  type AgentProcessManagerResetInput,
  type AgentSlot,
  type ResolvedAgentProcessManagerDeps,
} from './agent-slot-registry.js';
import type { ConfirmedStopAdapterDeps } from './stop-agent-confirmed-adapter.js';
import type { AgentStateReadOptions } from '../../../../infrastructure/machine/daemon-state.js';
import type { AgentLifecyclePortAdapterDeps } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-port-adapters.js';
import { createAgentLifecycleRuntime } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-runtime.js';
import {
  type EnsureRunningOpts,
  type HandleExitOpts,
  type OperationResult,
  type StopOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import type { StoppedTarget } from '../../../domain/entities/agent-lifecycle-fact.js';
import type {
  AgentPresenceChangedHandler,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
  AgentTurnProgressHandler,
  AgentWorkspacePresence,
} from '../../../domain/entities/agent-process.js';
import type { AgentStopTargetDescriptor } from '../../../domain/entities/agent-stop.js';
import type { AcceptedDeliveryObservation } from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { AgentStartProbe } from '../service/ports/agent-process-lifecycle.js';

// Re-exported from AgentLifecycleService — authoritative definitions.
// APM uses these for its imperative (async/await) public API.
export type {
  OperationResult,
  EnsureRunningOpts,
  StopOpts,
  HandleExitOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
export type { AgentSlot, AgentProcessManagerDeps } from './agent-slot-registry.js';
// fallow-ignore-next-line unused-export
export { STOPPING_TIMEOUT_MS } from './agent-slot-registry.js';
// fallow-ignore-next-line unused-export
export { AGENT_LIVENESS_SWEEP_INTERVAL_MS } from './agent-process-exit.js';
export type {
  AgentSessionLostEvent,
  AgentStartedEvent,
  AgentTurnEndedEvent,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
} from '../../../domain/entities/agent-process.js';

export class AgentProcessManager {
  private readonly registry: AgentSlotRegistry;
  private readonly spawn: AgentProcessSpawn;
  private readonly exit: AgentProcessExit;
  private readonly stopModule: AgentProcessStop;

  constructor(deps: AgentProcessManagerDeps) {
    const resolvedDeps: ResolvedAgentProcessManagerDeps = {
      ...deps,
    };

    // Create lifecycle runtime — delegates slot state machine to AgentLifecycleService
    const exitHolder: { current?: AgentProcessExit } = {};
    const portAdapterDeps: AgentLifecyclePortAdapterDeps = {
      spawning: resolvedDeps.spawning,
      agentServices: resolvedDeps.agentServices,
      sessionId: resolvedDeps.sessionId,
      machineId: resolvedDeps.machineId,
      convexUrl: resolvedDeps.convexUrl,
      onAgentEnd: (args) => void exitHolder.current?.runHandleAgentEnd(args),
    };
    const lifecycle = createAgentLifecycleRuntime(portAdapterDeps);

    this.registry = new AgentSlotRegistry(resolvedDeps, lifecycle);
    const exit = new AgentProcessExit(this.registry);
    exitHolder.current = exit;
    this.exit = exit;
    this.stopModule = new AgentProcessStop(this.registry, exit);
    exit.bindStop(this.stopModule);
    exit.bindRuntime({
      reapDeadAgentProcesses: () => this.reapDeadAgentProcesses(),
      handleExit: (opts) => this.handleExit(opts),
    });
    this.spawn = new AgentProcessSpawn(this.registry, exit, this.stopModule);
  }

  // ── Serialized operations and subscribers ────────────────────────────────

  runSerializedForAgent<T>(
    key: { chatroomId: string; role: string; workingDir?: string },
    operation: () => Promise<T>
  ): Promise<T> {
    return this.registry.runSerializedForAgent(key, operation);
  }

  whenTurnEndsIdle(): Promise<void> {
    return this.registry.whenTurnEndsIdle();
  }

  subscribeAgentTurnEnded(handler: AgentTurnEndedHandler): () => void {
    return this.registry.subscribeAgentTurnEnded(handler);
  }

  subscribeAgentStarted(handler: AgentStartedHandler): () => void {
    return this.registry.subscribeAgentStarted(handler);
  }

  subscribeAgentSessionLost(handler: AgentSessionLostHandler): () => void {
    return this.registry.subscribeAgentSessionLost(handler);
  }

  subscribeAgentTurnProgress(handler: AgentTurnProgressHandler): () => void {
    return this.registry.subscribeAgentTurnProgress(handler);
  }

  subscribeAgentPresenceChanged(handler: AgentPresenceChangedHandler): () => void {
    return this.registry.subscribeAgentPresenceChanged(handler);
  }

  listWorkspacePresences(): AgentWorkspacePresence[] {
    return this.registry.listWorkspacePresences();
  }

  // ── Liveness ─────────────────────────────────────────────────────────────

  reapDeadAgentProcesses(): Promise<number> {
    return this.exit.reapDeadAgentProcesses();
  }

  startLivenessSweep(intervalMs = AGENT_LIVENESS_SWEEP_INTERVAL_MS): void {
    this.exit.startLivenessSweep(intervalMs);
  }

  stopLivenessSweep(): void {
    this.exit.stopLivenessSweep();
  }

  // ── Stop intent ──────────────────────────────────────────────────────────

  markStopIntent(
    chatroomId: string,
    role: string,
    reason: string,
    pid?: number,
    workingDir?: string
  ): number {
    return this.registry.markStopIntent(chatroomId, role, reason, pid, workingDir);
  }

  markChatroomStopIntent(chatroomId: string, reason: string): void {
    this.registry.markChatroomStopIntent(chatroomId, reason);
  }

  /** Roles that hold stop intent in one room, including slots with no process. */
  listStopIntentTargets(chatroomId: string): StoppedTarget[] {
    return this.registry.listStopIntentTargets(chatroomId);
  }

  isStopRequested(
    chatroomId: string,
    role: string,
    generation?: number,
    workingDir?: string
  ): boolean {
    return this.registry.isStopRequested(chatroomId, role, generation, workingDir);
  }

  // ── Start ────────────────────────────────────────────────────────────────

  probeStart(opts: EnsureRunningOpts): Promise<AgentStartProbe> {
    return this.spawn.probeStart(opts);
  }

  /**
   * Whether a spawned pid is still a live OS process.
   *
   * Constraint: the in-memory slot state can lag a dead process, so a caller that
   * reports a start as ready must check the pid, not the slot state.
   */
  isProcessPidAlive(pid: number): boolean {
    return this.registry.isProcessPidAlive(pid);
  }

  ensureRunning(opts: EnsureRunningOpts): Promise<OperationResult> {
    return this.spawn.ensureRunning(opts);
  }

  resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Promise<void> {
    return this.spawn.resumeTurnForSlot(args);
  }

  // ── Stop ─────────────────────────────────────────────────────────────────

  stop(opts: StopOpts): Promise<{ success: boolean }> {
    return this.stopModule.stop(opts);
  }

  discoverStopTargets(
    chatroomId: string,
    options?: AgentStateReadOptions
  ): Promise<AgentStopTargetDescriptor[]> {
    return this.stopModule.discoverStopTargets(chatroomId, options);
  }

  awaitRoomLifecycleSettled(chatroomId: string, signal?: AbortSignal): Promise<void> {
    return this.stopModule.awaitRoomLifecycleSettled(chatroomId, signal);
  }

  getConfirmedStopAdapterDeps(): ConfirmedStopAdapterDeps {
    return this.stopModule.getConfirmedStopAdapterDeps();
  }

  bindStopTarget(args: {
    chatroomId: string;
    role: string;
    pid: number;
    stopCommandId: string;
    targetKey: string;
    workingDir?: string | undefined;
  }): void {
    this.stopModule.bindStopTarget(args);
  }

  clearStuckStoppingSlot(
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ): Promise<boolean> {
    return this.stopModule.clearStuckStoppingSlot(chatroomId, role, options);
  }

  clearAllStuckStoppingSlots(): Promise<number> {
    return this.stopModule.clearAllStuckStoppingSlots();
  }

  reset(input: AgentProcessManagerResetInput): Promise<void> {
    return this.stopModule.reset(input);
  }

  // ── Exit ─────────────────────────────────────────────────────────────────

  handleExit(opts: HandleExitOpts): Promise<void> {
    return this.exit.handleExit(opts);
  }

  // ── Read views ───────────────────────────────────────────────────────────

  getSlot(chatroomId: string, role: string, workingDir?: string): AgentSlot | undefined {
    return this.registry.getSlot(chatroomId, role, workingDir);
  }

  listActive(): { chatroomId: string; role: string; slot: AgentSlot }[] {
    return this.registry.listActive();
  }

  listAllSlots(): { chatroomId: string; role: string; slot: AgentSlot }[] {
    return this.registry.listAllSlots();
  }

  /**
   * Return a JSON-safe diagnostic snapshot of the manager's local state.
   * This is intentionally read-only and is exposed only through the local
   * daemon diagnostics endpoint.
   */
  getDebugState(chatroomId?: string): {
    slots: ReturnType<AgentSlotRegistry['getDebugSlots']>;
    serializedOperationKeys: string[];
    exitRetryQueue: { chatroomId: string; role: string }[];
  } {
    return {
      slots: this.registry.getDebugSlots(chatroomId),
      serializedOperationKeys: this.registry.serializedOperationKeys(chatroomId),
      exitRetryQueue: this.exit.getExitRetryQueueForDebug(chatroomId),
    };
  }
}

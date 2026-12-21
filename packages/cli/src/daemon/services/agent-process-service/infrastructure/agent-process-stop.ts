// fallow-ignore-file complexity
/**
 * AgentProcessStop — stop handling for the agent process manager.
 *
 * Owns: the stop bracket, stop-target discovery, confirmed stop execution, the
 * stuck-stopping timeout clear, the process kill fallback, and the manager reset.
 */
import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import { Effect } from 'effect';

import { untrackChildPid } from './adapters/orphan-process-tracker.js';
import type { AgentProcessExit } from './agent-process-exit.js';
import {
  agentKey,
  parseAgentKey,
  STOPPING_TIMEOUT_MS,
  type AgentProcessManagerResetInput,
  type AgentSlot,
  type AgentSlotRegistry,
} from './agent-slot-registry.js';
import { buildStopTargetDescriptor, runConfirmedStop } from './stop-agent-confirmed-adapter.js';
import type { ConfirmedStopAdapterDeps } from './stop-agent-confirmed-adapter.js';
import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import type { AgentStateReadOptions } from '../../../../infrastructure/machine/daemon-state.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import {
  AgentLifecycleService,
  type OperationResult,
  type StopOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import { normalizeWorkingDirForLookup } from '../../../../infrastructure/services/workspace/normalize-working-dir.js';
import { AGENT_SLOT_STATE } from '../../../domain/entities/agent-slot.js';
import { AgentStopError } from '../../../domain/entities/agent-stop.js';
import type {
  AgentStopReason,
  AgentStopTargetDescriptor,
} from '../../../domain/entities/agent-stop.js';
import { logDaemonAuditEvent } from '../../../infrastructure/event-stream/daemon-event-emitter.js';

/**
 * Local interpretation of one in-memory slot at the stop-discovery boundary.
 * The slot is a mutable runtime mirror, so discovery classifies it once instead
 * of re-reading partial runtime fields in strict and best-effort consumers.
 */
type InMemoryStopDescriptor =
  | { kind: 'placeholder' }
  | { kind: 'idle_no_process' }
  | { kind: 'ambiguous' }
  | { kind: 'target'; pid: number; harness: AgentHarness; workingDir: string | undefined };

/**
 * A positive PID is a target in any state: an idle slot can still own a live
 * process after a failed stop followed by a denied start reset the state
 * without clearing the PID. Only harness-less slots fall back to persistence.
 */
function describeInMemoryStopSlot(slot: AgentSlot): InMemoryStopDescriptor {
  const { harness, pid, state, workingDir } = slot;
  if (!harness) return { kind: 'placeholder' };
  if (pid !== undefined && pid > 0) return { kind: 'target', pid, harness, workingDir };
  return state === AGENT_SLOT_STATE.IDLE ? { kind: 'idle_no_process' } : { kind: 'ambiguous' };
}

export class AgentProcessStop {
  constructor(
    private readonly registry: AgentSlotRegistry,
    private readonly exit: AgentProcessExit
  ) {}

  private get deps() {
    return this.registry.deps;
  }

  /** True once a stopping slot has been stopping for STOPPING_TIMEOUT_MS. A slot with no stoppingSince counts as timed out. */
  isStopTimedOut(slot: AgentSlot): boolean {
    return (
      slot.stoppingSince === undefined ||
      this.deps.clock.now() - slot.stoppingSince >= STOPPING_TIMEOUT_MS
    );
  }

  // ── Stop bracket ─────────────────────────────────────────────────────────

  async stop(opts: StopOpts): Promise<{ success: boolean }> {
    const slot = this.registry.getSlotFromMirror(opts.chatroomId, opts.role, opts.workingDir);
    const resolvedOpts = {
      ...opts,
      ...(opts.workingDir === undefined && slot?.workingDir ? { workingDir: slot.workingDir } : {}),
    };
    const key = agentKey(opts.chatroomId, opts.role, resolvedOpts.workingDir);

    this.registry.markStopIntent(
      resolvedOpts.chatroomId,
      resolvedOpts.role,
      resolvedOpts.reason,
      opts.pid ?? slot?.pid,
      resolvedOpts.workingDir
    );

    const earlyResult = await this.handleStopEarlyReturns(slot, resolvedOpts, key);
    if (earlyResult) {
      return earlyResult;
    }

    // At this point, slot is guaranteed to be defined with a pid; state already 'stopping'
    // and pendingOperation already set by handleStopEarlyReturns
    const actualSlot = slot as NonNullable<typeof slot>;
    if (actualSlot.pendingOperation) {
      await actualSlot.pendingOperation;
    }
    return { success: true };
  }

  private async handleStopEarlyReturns(
    slot: AgentSlot | undefined,
    opts: StopOpts,
    key: string
  ): Promise<{ success: boolean } | null> {
    if (!slot || slot.state === AGENT_SLOT_STATE.IDLE) {
      await this.killAndRecordForIdleSlot(slot, opts);
      return { success: true };
    }
    if (slot.state === AGENT_SLOT_STATE.STOPPING && slot.pendingOperation) {
      await slot.pendingOperation;
      return { success: true };
    }

    const pid = slot.pid;
    if (!pid) {
      slot.state = AGENT_SLOT_STATE.IDLE;
      slot.pendingOperation = undefined;
      this.registry.notifyAgentPresenceChanged();
      return { success: true };
    }

    // CRITICAL: claim stopping synchronously, then start doStop and store the promise
    // so concurrent callers can await the same operation instead of spawning their own.
    slot.state = AGENT_SLOT_STATE.STOPPING;
    const stopGeneration = slot.stopGeneration ?? 0;
    slot.stoppingSince = this.deps.clock.now();
    const operation = this.doStop(key, slot, pid, opts, stopGeneration);
    slot.pendingOperation = operation;
    return null;
  }

  private async killAndRecordForIdleSlot(
    slot: AgentSlot | undefined,
    opts: StopOpts
  ): Promise<void> {
    const eventPid = opts.pid;
    if (eventPid && eventPid > 0) {
      try {
        this.deps.processes.kill(eventPid, 'SIGTERM');
      } catch {
        // Process may already be dead
      }
    }

    const exitArgs = {
      sessionId: this.deps.sessionId,
      machineId: this.deps.machineId,
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: eventPid ?? 0,
      stopReason: opts.reason,
      exitCode: undefined as number | undefined,
      signal: undefined as string | undefined,
      agentHarness: undefined as string | undefined,
    };
    this.exit.recordAgentExit(opts.role, exitArgs, 'Failed to record agent exit (idle cleanup)');
  }

  async doStop(
    key: string,
    slot: AgentSlot,
    pid: number,
    opts: StopOpts,
    stopGeneration: number
  ): Promise<OperationResult> {
    try {
      const harness = slot.harness;

      if (!harness) {
        await this.killProcessWithFallback(pid);
        if (isProcessAlive(this.deps.processes.kill, pid)) return { success: false };
      } else {
        await runConfirmedStop({
          deps: {
            machineId: this.deps.machineId,
            sessionId: this.deps.sessionId,
            agentServices: this.deps.agentServices,
            processes: this.deps.processes,
            lifecycleOutbox: {
              // The stop owns the exited fact only while the slot still holds this pid. After a
              // force-clear (stuck stop), the slot already emitted it. A late fact would double-project.
              enqueue: (fact) => {
                if (slot.pid === pid) return this.deps.lifecycleOutbox.enqueue(fact);
                console.log(
                  `[AgentProcessManager] dropped late exited fact for pid ${pid} (slot already cleared)`
                );
                return Promise.resolve({ success: true } as const);
              },
            },
            logEvent: this.deps.logEvent,
            clock: this.deps.clock,
            killProcessWithFallback: this.killProcessWithFallback.bind(this),
          },
          target: buildStopTargetDescriptor({
            machineId: this.deps.machineId,
            chatroomId: opts.chatroomId,
            role: opts.role,
            pid,
            agentHarness: harness,
            workingDir: opts.workingDir,
          }),
          reason: opts.reason as AgentStopReason,
          timeoutMs: STOPPING_TIMEOUT_MS,
        });
      }
    } catch (error) {
      if (error instanceof AgentStopError) {
        console.log(`   ⚠️  stop failed (${error.code}): ${error.message}`);
        return { success: false };
      }
      return { success: false };
    }

    if (slot.stopGeneration !== stopGeneration) {
      return { success: true };
    }

    this.registry.resetSlotAfterStop(slot);
    try {
      await this.deps.persistence.clearAgentPid(
        this.deps.machineId,
        opts.chatroomId,
        opts.role,
        opts.workingDir
      );
    } catch {
      // Non-critical
    }

    return { success: true };
  }

  private async killProcessWithFallback(pid: number): Promise<void> {
    try {
      this.deps.processes.kill(-pid, 'SIGTERM');
    } catch {
      // Process may already be dead
    }

    let dead = false;
    for (let i = 0; i < 20; i++) {
      await this.deps.clock.delay(500);
      if (!isProcessAlive(this.deps.processes.kill, pid)) {
        dead = true;
        break;
      }
    }

    if (!dead) {
      try {
        this.deps.processes.kill(-pid, 'SIGKILL');
      } catch {
        // Already dead
      }

      for (let i = 0; i < 10; i++) {
        await this.deps.clock.delay(500);
        if (!isProcessAlive(this.deps.processes.kill, pid)) {
          break;
        }
      }
    }

    for (const svc of this.deps.agentServices.values()) {
      svc.untrack(pid);
    }
  }

  // ── Stop discovery and confirmed stop ────────────────────────────────────

  async discoverStopTargets(
    chatroomId: string,
    options?: AgentStateReadOptions
  ): Promise<AgentStopTargetDescriptor[]> {
    const strict = options?.failureMode === 'strict';
    const targets = new Map<string, AgentStopTargetDescriptor>();
    // Physical identity: one OS process cannot serve two slots.
    const byPid = new Map<string, AgentStopTargetDescriptor>();

    const addTarget = (descriptor: {
      chatroomId: string;
      role: string;
      pid: number;
      harness: AgentHarness;
      workingDir?: string | undefined;
    }): void => {
      const target = buildStopTargetDescriptor({
        machineId: this.deps.machineId,
        chatroomId: descriptor.chatroomId,
        role: descriptor.role,
        pid: descriptor.pid,
        agentHarness: descriptor.harness,
        workingDir: descriptor.workingDir,
      });
      const pidKey = `${descriptor.chatroomId}|${descriptor.pid}`;
      const existing = byPid.get(pidKey);
      if (existing) {
        // Duplicate memory/persistence entry for the same process. Prefer the
        // descriptor that knows its directory, but never silently accept a
        // conflicting harness or directory.
        if (existing.agentHarness !== target.agentHarness)
          throw new Error(
            `conflicting stop descriptors for pid ${descriptor.pid} in room ${descriptor.chatroomId}`
          );
        const existingDir = existing.workingDir;
        const nextDir = target.workingDir;
        if (
          existingDir !== undefined &&
          nextDir !== undefined &&
          normalizeWorkingDirForLookup(existingDir) !== normalizeWorkingDirForLookup(nextDir)
        )
          throw new Error(
            `conflicting stop descriptors for pid ${descriptor.pid} in room ${descriptor.chatroomId}`
          );
        if (existingDir === undefined && nextDir !== undefined) {
          targets.delete(existing.targetKey);
          targets.set(target.targetKey, target);
          byPid.set(pidKey, target);
        }
        return;
      }
      byPid.set(pidKey, target);
      targets.set(target.targetKey, target);
    };

    for (const { chatroomId: cid, role, slot } of this.registry.listAllSlots()) {
      if (cid !== chatroomId) continue;
      const descriptor = describeInMemoryStopSlot(slot);
      if (descriptor.kind === 'ambiguous') {
        // A non-idle slot with a harness and no pid is an ambiguous descriptor.
        if (strict) throw new Error(`invalid in-memory stop descriptor for ${role} in room ${cid}`);
        continue;
      }
      // A stop-intent placeholder and an idle slot with no pid own no process;
      // persistence is the remaining source for a placeholder's process.
      if (descriptor.kind !== 'target') continue;
      addTarget({
        chatroomId: cid,
        role,
        pid: descriptor.pid,
        harness: descriptor.harness,
        workingDir: descriptor.workingDir,
      });
    }

    try {
      for (const { chatroomId: cid, role, entry } of await this.deps.persistence.listAgentEntries(
        this.deps.machineId,
        options
      )) {
        if (cid !== chatroomId) continue;
        if (!entry.pid || entry.pid <= 0 || !entry.harness) {
          if (strict)
            throw new Error(`invalid persisted stop descriptor for ${role} in room ${cid}`);
          continue;
        }
        addTarget({
          chatroomId: cid,
          role,
          pid: entry.pid,
          harness: entry.harness,
          workingDir: entry.workingDir,
        });
      }
    } catch (error) {
      // An ordinary stop may act on the in-memory subset. A marked team-switch
      // stop owns a durable barrier, so a partial view must fail the command and
      // let the lease retry instead of acknowledging a stop that missed a
      // process known only to persistence.
      if (strict) throw error;
      console.warn(`[daemon] failed to discover stop targets: ${(error as Error).message}`);
    }
    return [...targets.values()];
  }

  /**
   * Waits for every admitted local lifecycle operation and in-flight start in a chatroom to settle.
   * Called after the room stop fence so a spawn cannot finish after discovery and escape the stop.
   */
  async awaitRoomLifecycleSettled(chatroomId: string, signal?: AbortSignal): Promise<void> {
    const pending = [
      ...new Set(
        [...this.registry.slots.entries()]
          .filter(([key]) => parseAgentKey(key).chatroomId === chatroomId)
          .flatMap(([, slot]) => [slot.pendingOperation, slot.startOperation])
          .filter((op): op is Promise<OperationResult> => op !== undefined)
      ),
    ];
    if (pending.length === 0) return;
    if (signal?.aborted) throw signal.reason;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`timed out waiting for admitted lifecycle operations in room ${chatroomId}`)
          ),
        AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS
      );
      timer.unref?.();
    });
    try {
      // An operation may fail; that is the operation's own outcome. The drain
      // only requires it to be finished.
      await Promise.race([Promise.allSettled(pending), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  getConfirmedStopAdapterDeps(): ConfirmedStopAdapterDeps {
    return {
      machineId: this.deps.machineId,
      sessionId: this.deps.sessionId,
      agentServices: this.deps.agentServices,
      processes: this.deps.processes,
      lifecycleOutbox: this.deps.lifecycleOutbox,
      logEvent: this.deps.logEvent,
      clock: this.deps.clock,
      killProcessWithFallback: this.killProcessWithFallback.bind(this),
    };
  }

  /** Associate a local stopping slot with the durable stop target being executed. */
  bindStopTarget(args: {
    chatroomId: string;
    role: string;
    pid: number;
    stopCommandId: string;
    targetKey: string;
    workingDir?: string | undefined;
  }): void {
    const slot = this.registry.slots.get(agentKey(args.chatroomId, args.role, args.workingDir));
    if (!slot || slot.pid !== args.pid || slot.state !== AGENT_SLOT_STATE.STOPPING) return;
    slot.stopCommandId = args.stopCommandId;
    slot.stopTargetKey = args.targetKey;
  }

  // ── Stuck stopping clear ─────────────────────────────────────────────────

  /** Force-clear slots stuck in stopping beyond STOPPING_TIMEOUT_MS. Returns true if cleared. */
  async clearStuckStoppingSlot(
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ): Promise<boolean> {
    const slot = this.registry.getSlotFromMirror(chatroomId, role, options?.workingDir);
    if (!slot || slot.state !== AGENT_SLOT_STATE.STOPPING) {
      return false;
    }
    const key = agentKey(chatroomId, role, slot.workingDir);
    if (!this.isStopTimedOut(slot)) {
      return false;
    }
    await this.forceClearStuckStoppingSlot(
      key,
      slot,
      chatroomId,
      role,
      'daemon.stop_timeout',
      options?.clearStopIntent
    );
    console.warn(`[AgentProcessManager] ⚠️ Cleared stuck stopping slot for ${role}@${chatroomId}`);
    return true;
  }

  /** Force-clear every in-memory slot stuck in stopping. Returns count cleared. */
  async clearAllStuckStoppingSlots(): Promise<number> {
    let cleared = 0;
    for (const { chatroomId, role, slot } of this.registry.listAllSlots()) {
      if (await this.clearStuckStoppingSlot(chatroomId, role, { workingDir: slot.workingDir })) {
        cleared++;
      }
    }
    return cleared;
  }

  async forceClearStuckStoppingSlot(
    key: string,
    slot: AgentSlot,
    chatroomId: string,
    role: string,
    reason: 'daemon.stop_timeout',
    clearStopIntent = false
  ): Promise<void> {
    const pid = slot.pid;
    const harness = slot.harness;
    const durationMs = slot.stoppingSince
      ? this.deps.clock.now() - slot.stoppingSince
      : STOPPING_TIMEOUT_MS;

    this.registry.bumpStopGeneration(slot);
    this.registry.clearSlotRuntimeState(slot);
    // Clear the expired intent in the same synchronous transition as the slot.
    // Doing this after awaited cleanup could erase a newer stop request.
    if (clearStopIntent) {
      this.registry.clearStopIntent(slot);
    }

    void logDaemonAuditEvent(this.deps.logEvent, {
      type: 'agent.stopTimeout',
      chatroomId,
      role,
      machineId: this.deps.machineId,
      pid,
      durationMs,
    }).catch((err: Error) => {
      console.log(`   ⚠️  Failed to emit agent.stopTimeout event: ${err.message}`);
    });

    if (pid) {
      try {
        this.deps.processes.kill(-pid, 'SIGKILL');
      } catch {
        // already dead
      }
      const exitArgs = {
        sessionId: this.deps.sessionId,
        machineId: this.deps.machineId,
        chatroomId,
        role,
        pid,
        stopReason: reason,
        exitCode: undefined as number | undefined,
        signal: 'SIGKILL' as const,
        agentHarness: harness,
        workingDir: slot.workingDir,
      };
      this.exit.recordAgentExit(role, exitArgs, 'Failed to record stop-timeout exit');
    }
    await this.exit.clearAgentPidQuietly(chatroomId, role, slot.workingDir);
  }

  // ── Reset ────────────────────────────────────────────────────────────────

  /**
   * Stop all known agent processes and clear manager/runtime state.
   *
   * Reset is deliberately explicit and destructive to in-memory coordination
   * state: the next command starts from an empty manager rather than inheriting
   * stale slots, session snapshots, or retry work from the previous state.
   */
  async reset(input: AgentProcessManagerResetInput): Promise<void> {
    const roleKey = input.scope === 'chatroom-role' ? input.role.toLowerCase() : undefined;
    const matchesScope = (candidateChatroomId: string, candidateRole: string): boolean =>
      candidateChatroomId === input.chatroomId &&
      (roleKey === undefined || candidateRole.toLowerCase() === roleKey);
    const knownEntries = new Map<
      string,
      {
        chatroomId: string;
        role: string;
        pid: number;
        harness: AgentHarness;
        workingDir?: string | undefined;
      }
    >();

    for (const { chatroomId: slotChatroomId, role, slot } of this.registry.listAllSlots()) {
      if (!matchesScope(slotChatroomId, role)) continue;
      if (slot.pid && slot.harness) {
        knownEntries.set(agentKey(slotChatroomId, role, slot.workingDir), {
          chatroomId: slotChatroomId,
          role,
          pid: slot.pid,
          harness: slot.harness,
          workingDir: slot.workingDir,
        });
      }
    }

    try {
      for (const {
        chatroomId: entryChatroomId,
        role,
        entry,
      } of await this.deps.persistence.listAgentEntries(this.deps.machineId)) {
        if (!matchesScope(entryChatroomId, role)) continue;
        knownEntries.set(agentKey(entryChatroomId, role, entry.workingDir), {
          chatroomId: entryChatroomId,
          role,
          pid: entry.pid,
          harness: entry.harness,
          workingDir: entry.workingDir,
        });
      }
    } catch {
      // In-memory state can still be reset when persistence is unavailable.
    }

    for (const { chatroomId, role, pid, harness, workingDir } of knownEntries.values()) {
      await this.stopPersistedProcess(pid, harness);
      await this.exit.clearAgentPidQuietly(chatroomId, role, workingDir);
    }

    this.exit.removeExitRetryItems((item) => matchesScope(item.args.chatroomId, item.role));
    for (const key of [...this.registry.slots.keys()]) {
      const identity = parseAgentKey(key);
      if (matchesScope(identity.chatroomId, identity.role)) this.registry.slots.delete(key);
    }
    this.registry.notifyAgentPresenceChanged();
    await this.registry.lifecycle.runPromise(
      Effect.gen(function* () {
        const svc = yield* AgentLifecycleService;
        yield* svc.reset(input);
      })
    );
  }

  async stopPersistedProcess(pid: number, harness: AgentHarness): Promise<void> {
    const service = this.deps.agentServices.get(harness);
    if (service) {
      try {
        await service.stop(pid);
        service.untrack(pid);
      } catch {
        // Process cleanup is best-effort
      }
    } else {
      try {
        this.deps.processes.kill(-pid, 'SIGTERM');
      } catch {
        // Process may already be dead
      }

      for (const svc of this.deps.agentServices.values()) {
        svc.untrack(pid);
      }
    }

    untrackChildPid(pid);
  }
}

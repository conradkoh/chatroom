/**
 * Daemon Types — shared type definitions for the daemon command module.
 */

import type {
  AgentStartReason,
  AgentStopReason,
} from '@workspace/backend/src/domain/entities/agent';
import type { ConvexHttpClient } from 'convex/browser';

import type { MachineStateOps, SpawningOps } from './daemon-deps.js';
import type { BackendOps, FsOps } from '../../infrastructure/deps/index.js';
import type { AgentHarness, MachineConfig } from '../../infrastructure/machine/types.js';
import type { SessionId } from '../../utils/session-id.js';
import type {
  AgentCommandStreamEntry,
  MachineActionStreamEntry,
} from '../domain/entities/machine-action-stream.js';
import type { MachineActionStreamFeed } from '../inbound/action-stream/machine-action-stream-feed.js';
import type { MachineActionStream } from '../inbound/action-stream/machine-action-stream.js';
import type { ScopedActionDispatcher } from '../inbound/action-stream/scoped-action-dispatcher.js';
import type { InboundHandlerSlot } from '../inbound/handler-slot.js';
import type { WorkspaceMembershipFeed } from '../inbound/state-feed/workspace-membership-feed.js';
import type { TaskStateRepository } from '../infrastructure/inbox/task-state-repository.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';
import type { AgentLifecycleOutboxRegistry } from '../infrastructure/outbox/agent-lifecycle-outbox.js';
import type { WorkspaceStateOutboxRegistry } from '../infrastructure/outbox/workspace-state-outbox.js';
import type { AgentConfigRegistry } from '../services/chatroom-workspace-configuration-service/index.js';
import type {
  AgentProcessManager,
  AgentProcessManagerService,
  TaskDeliverySnapshotStore,
  TaskService,
} from '../services/service-interfaces.js';
import type { WorkspaceService } from '../services/workspace-service/index.js';
// ─── Session & Config Types ─────────────────────────────────────────────────

export type { MachineConfig, AgentHarness };

// Re-export from canonical source (services/backend/src/daemon/domain/entities/agent.ts)
export type StartAgentReason = AgentStartReason;
export type StopAgentReason = AgentStopReason;

// ─── Command Types ──────────────────────────────────────────────────────────

/**
 * Start an agent process in a chatroom.
 * Requires chatroomId, role, and agentHarness. Model and workingDir are optional.
 */
export interface StartAgentCommand {
  type: 'start-agent';
  /**
   * Mandatory reason for the start command.
   * Logged by the daemon to distinguish automatic restarts from user-initiated starts.
   */
  reason: StartAgentReason;
  payload:
    | {
        chatroomId: string;
        role: string;
        agentHarness: AgentHarness;
        model?: string | undefined;
        workingDir?: string | undefined;
      }
    | undefined;
}

/**
 * Stop a running agent process in a chatroom.
 * Requires chatroomId and role to identify the target agent.
 */
export interface StopAgentCommand {
  type: 'stop-agent';
  /**
   * Mandatory reason for the stop command.
   * Logged by the daemon to distinguish user-initiated stops from automatic deduplication.
   */
  reason: StopAgentReason;
  payload: {
    chatroomId: string;
    role: string;
  };
}

/**
 * Discriminated union of all machine commands.
 * The `type` field determines which payload shape is available,
 * enabling TypeScript to narrow types in switch/case branches.
 */
export type MachineCommand = StartAgentCommand | StopAgentCommand;

/** Result returned by individual command handlers. */
export interface CommandResult {
  result: string;
  failed: boolean;
}

/** Convex client type used throughout the daemon (an HTTP client). */
export type ConvexClient = ConvexHttpClient;

// ─── Daemon Session Init (W10 — flat bootstrap shape) ───────────────────────

/**
 * Flat bootstrap data for building Effect service layers.
 * Used at the init → layer boundary (W10 migration complete).
 *
 * Key difference from the old nested shape: deps are flattened — `backend` and `fs`
 * are top-level fields, not nested under `deps`.
 */
export interface DaemonSessionInit {
  // ─── Identity ─────────────────────────────────────────────────────
  client: ConvexClient;
  sessionId: SessionId;
  machineId: string;
  config: MachineConfig | null;
  convexUrl: string;

  // ─── Flat deps (no .deps. indirection) ────────────────────────────
  backend: BackendOps;
  fs: FsOps;
  machine: MachineStateOps;
  spawning: SpawningOps;
  agentProcessManager: AgentProcessManager;
  agentProcessManagerService: AgentProcessManagerService;
  taskService: TaskService;
  /** Shared in-memory delivery snapshots staged by the CLI gateway. */
  snapshots: TaskDeliverySnapshotStore;
  /** Durable task state shared by the task service and the active-task marker store. */
  taskStateRepository: TaskStateRepository;
  agentConfigRegistry: AgentConfigRegistry;
  /** One durable machine action cursor and the ordered apply loop for every stream kind. */
  machineActionStream: MachineActionStream;
  /** Durable scope-partitioned queue that executes accepted action-stream entries. */
  machineActionDispatcher?: ScopedActionDispatcher<MachineActionStreamEntry> | undefined;
  /** Late-bound handler for stream command entries; the runtime sets it before the stream starts. */
  commandStreamHandlerSlot: InboundHandlerSlot<AgentCommandStreamEntry>;
  /** Head watch that nudges the machine action stream sync; the feed owns the Convex watch. */
  machineActionStreamFeed: MachineActionStreamFeed;
  agentLifecycleOutbox: AgentLifecycleOutboxRegistry;
  /** Sole owner of per-directory monitoring and workspace state sync. */
  workspaceService: WorkspaceService;
  /** Registered working dirs watch, shared by the workspace service and the git-request source. */
  workspaceMembershipFeed: WorkspaceMembershipFeed;
  /** Durable workspace-state outbox behind `workspaceService`. The runtime flushes it on shutdown. */
  workspaceStateOutbox: WorkspaceStateOutboxRegistry;

  // ─── Shared data ──────────────────────────────────────────────────
  agentServices: Map<string, RemoteAgentService>;
  logger?: Pick<Console, 'log' | 'warn'> | undefined;

  // ─── Mutable state (shared reference semantics) ───────────────────
  lastPushedModels: Record<string, string[]> | null;
  lastPushedHarnessFingerprint: string | null;

  /** Persists structured chatroom events to daemon-local SQLite. */
  logEvent: (event: Record<string, unknown>) => Promise<void>;
}

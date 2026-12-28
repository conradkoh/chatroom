import type { AgentSlotState } from './agent-slot.js';
import type { AgentProcessStartReason } from './agent-start-reason.js';
import type { NativeTurnPhase } from './native-turn-phase.js';
import type { TurnCompletionResult } from './turn-completion.js';

export type AgentProcessSlotState = AgentSlotState;

/** Stable read model exposed to application and task services. */
export interface AgentProcessSlotView {
  readonly state: AgentProcessSlotState;
  readonly pid?: number | undefined;
  /** Configuration of the current/last process, owned by the agent process service. */
  readonly harness?: string | undefined;
  readonly model?: string | undefined;
  readonly workingDir?: string | undefined;
  readonly harnessSessionId?: string | undefined;
  readonly nativeTurnPhase?: NativeTurnPhase | undefined;
  /** True once the live harness session has accepted a prompt turn; absent when unobserved. */
  readonly hasServedTurn?: boolean | undefined;
  /** Stop intent held for this slot; cleared only by a reset or an explicit start. */
  readonly stopRequested?: boolean | undefined;
  /** Why the slot is stopping (for example user.stop or daemon.respawn). */
  readonly expectedStopReason?: string | undefined;
}

export interface AgentTurnEndedEvent {
  readonly chatroomId: string;
  readonly role: string;
  readonly pid: number;
  readonly harness: string;
  readonly slot: AgentProcessSlotView;
  readonly eventId: string;
  /** The process manager normalizes missing provider results before publishing. */
  readonly completion: TurnCompletionResult;
}

export type AgentTurnDisposition = { readonly kind: 'release-slot' };

export type AgentTurnEndedHandler = (
  event: AgentTurnEndedEvent
) => Promise<AgentTurnDisposition | void>;

export interface AgentStartedEvent {
  readonly chatroomId: string;
  readonly role: string;
  /** Start reason from the spawn input (e.g. user.start, platform.pending_task_wake). */
  readonly reason?: AgentProcessStartReason | undefined;
}

export type AgentStartedHandler = (event: AgentStartedEvent) => Promise<void>;

export interface AgentSessionLostEvent {
  readonly chatroomId: string;
  readonly role: string;
  /** PID of the daemon-managed process slot (keeper/server for SDK harnesses). */
  readonly pid: number;
  readonly harnessSessionId?: string | undefined;
}

export type AgentSessionLostHandler = (event: AgentSessionLostEvent) => void;

/** The agent process is producing output/progress while a slot is active. */
export interface AgentTurnProgressEvent {
  readonly chatroomId: string;
  readonly role: string;
  readonly isFirstForTurn: boolean;
}

export type AgentTurnProgressHandler = (event: AgentTurnProgressEvent) => void;

/** One agent the daemon holds as present in a working directory. */
export interface AgentWorkspacePresence {
  readonly chatroomId: string;
  readonly role: string;
  /** As spawned; consumers normalize. */
  readonly workingDir: string;
}

/**
 * Fired after any slot transition that may change presence. Carries no payload: re-read
 * listWorkspacePresences() for the full snapshot.
 */
export type AgentPresenceChangedHandler = () => void;

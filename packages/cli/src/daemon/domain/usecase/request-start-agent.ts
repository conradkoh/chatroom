/**
 * Handles an `agent.requestStart` command from the machine action stream.
 *
 * Convex validates authority and appends the start action. The daemon decides
 * from its own slot whether the request starts, no-ops, or restarts:
 * - an already running slot restarts only for a user restart reason; any other
 *   start no-ops (the process manager ensures a second start never spawns);
 * - a user restart for a slot that is not running no-ops: the saved
 *   configuration is used on the next start;
 * - every other start starts the slot from the requested configuration.
 */

import { startAgent, type StartAgentDeps, type StartAgentInput } from './start-agent.js';
import {
  isAgentSlotStarted,
  type AgentSlotSnapshot,
  type AgentSlotState,
} from '../entities/agent-slot.js';
import { AgentStartReasonCode } from '../entities/agent-start-reason.js';
import type { AgentHarness } from '../entities/harness-shared-types.js';

export interface RequestStartAgentEvent {
  _id: string;
  chatroomId: string;
  role: string;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  reason: string;
  deadline: number;
  wantResume: boolean;
}

/** Local slot facts the daemon decides from. */
export interface RequestStartAgentSlotPort {
  getSlot(
    chatroomId: string,
    role: string,
    workingDir: string
  ): { readonly state: AgentSlotState; readonly pid?: number | undefined } | undefined;
}

export interface RequestStartAgentDeps extends StartAgentDeps {
  /** True when the wire reason is a known agent start reason. */
  isValidStartReason(reason: string): boolean;
  /** The daemon's own process state; liveness is never read from the backend. */
  slot: RequestStartAgentSlotPort;
  /** Restarts one running slot from the requested configuration. */
  restart: (event: RequestStartAgentEvent) => Promise<void>;
}

function isSlotRunning(slot: AgentSlotSnapshot | undefined): boolean {
  return slot !== undefined && isAgentSlotStarted(slot);
}

export async function requestStartAgent(
  deps: RequestStartAgentDeps,
  event: RequestStartAgentEvent
): Promise<void> {
  if (!deps.isValidStartReason(event.reason)) {
    await deps.session.emitAgentStartFailed({
      chatroomId: event.chatroomId,
      role: event.role,
      error: `Invalid agent start reason: ${event.reason}`,
    });
    return;
  }
  if (event.reason === AgentStartReasonCode.USER_RESTART) {
    // A config change restarts only a running slot. A stopped slot keeps the
    // saved configuration for its next start.
    const slot = deps.slot.getSlot(event.chatroomId, event.role, event.workingDir);
    if (isSlotRunning(slot)) await deps.restart(event);
    return;
  }
  await startAgent(deps, {
    commandId: event._id,
    chatroomId: event.chatroomId,
    role: event.role,
    agentHarness: event.agentHarness,
    model: event.model,
    workingDir: event.workingDir,
    reason: event.reason as StartAgentInput['reason'],
    deadline: event.deadline,
    wantResume: event.wantResume,
  });
}

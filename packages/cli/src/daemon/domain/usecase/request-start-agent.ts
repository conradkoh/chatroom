/**
 * Handles an `agent.requestStart` command from the machine command inbox.
 * Validates the wire reason, then delegates to the startAgent use case.
 */

import { startAgent, type StartAgentDeps, type StartAgentInput } from './start-agent.js';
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

export interface RequestStartAgentDeps extends StartAgentDeps {
  /** True when the wire reason is a known agent start reason. */
  isValidStartReason(reason: string): boolean;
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

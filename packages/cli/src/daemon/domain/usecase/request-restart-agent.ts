/**
 * Handles an `agent.restart` command from the machine command inbox.
 * Delegates to the restartAgent use case with the native delivery that is ready at dispatch time.
 */

import type { AgentConfigEntry } from './reconcile-agent-config-inbox.js';
import { restartAgent, type RestartAgentDeps } from './restart-agent.js';
import type { AgentStopReason } from '../entities/agent-stop.js';

export interface RequestRestartAgentEvent {
  _id: string;
  chatroomId: string;
  machineId: string;
  role: string;
  agentHarness: string;
  model: string;
  workingDir: string;
  correlationId: string;
  deadline: number;
  wantResume: boolean;
}

/** Native task delivery surface needed by the restart path. */
export interface NativeDeliveryPort {
  stopRole(args: {
    chatroomId: string;
    role: string;
    reason: AgentStopReason;
    mode: 'automatic' | 'explicit';
    reconcile?: boolean | undefined;
  }): Promise<{ released: number }>;
  reconcileAfterAgentRestart(args: {
    chatroomId: string;
    role: string;
    agentConfigOverride?: AgentConfigEntry;
  }): Promise<string[]>;
}

export type RequestRestartAgentDeps = RestartAgentDeps;

export async function requestRestartAgent(
  deps: RequestRestartAgentDeps,
  event: RequestRestartAgentEvent
): Promise<void> {
  await restartAgent(deps, {
    commandId: event._id,
    chatroomId: event.chatroomId,
    machineId: event.machineId,
    role: event.role,
    agentHarness: event.agentHarness,
    model: event.model,
    workingDir: event.workingDir,
    correlationId: event.correlationId,
    deadline: event.deadline,
    wantResume: event.wantResume,
  });
}

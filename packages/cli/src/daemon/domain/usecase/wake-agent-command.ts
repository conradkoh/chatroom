/**
 * Handles an `agent_wake` action from the machine action stream.
 *
 * Convex appends one wake action for every configured team role of the room on
 * its routing machine. The daemon decides per role whether to wake or skip:
 * a role without a ready applied configuration, or a slot that is not idle, is
 * a no-op. Otherwise the role starts from its applied configuration.
 */

import type { AgentConfigEntry, AgentConfigState } from './reconcile-agent-config-inbox.js';
import { startAgent, type StartAgentDeps } from './start-agent.js';
import { AGENT_SLOT_STATE, type AgentSlotState } from '../entities/agent-slot.js';
import type { AgentHarness } from '../entities/harness-shared-types.js';

export interface WakeAgentCommandDeps {
  /** Durable applied configuration map fed by the machine action stream. */
  config: {
    get(chatroomId: string, role: string, workingDir?: string): AgentConfigEntry | undefined;
    state(chatroomId: string, role: string, workingDir?: string): AgentConfigState;
  };
  /** Local agent slots; the daemon's own process state decides wake or no-op. */
  slots: {
    getSlot(
      chatroomId: string,
      role: string,
      workingDir?: string
    ): { readonly state: AgentSlotState } | undefined;
  };
  start: StartAgentDeps;
  now?: (() => number) | undefined;
  log?: ((message: string) => void) | undefined;
}

export interface WakeAgentCommandEvent {
  _id: string;
  chatroomId: string;
  workspaceId: string;
  workingDir: string;
  roles: readonly string[];
  deadline: number;
}

export async function wakeAgentCommand(
  deps: WakeAgentCommandDeps,
  event: WakeAgentCommandEvent
): Promise<void> {
  const now = deps.now?.() ?? Date.now();
  const log = deps.log ?? console.log;
  if (now > event.deadline) {
    log(`[daemon] ⏰ Skipping expired agent_wake (id: ${event._id})`);
    return;
  }
  for (const role of event.roles) {
    const normalized = role.trim().toLowerCase();
    if (normalized === '' || normalized === 'user') continue;
    // A syncing or absent configuration is not a wake: the stream position
    // decides, never a guessed default.
    if (deps.config.state(event.chatroomId, normalized, event.workingDir) !== 'ready') continue;
    const config = deps.config.get(event.chatroomId, normalized, event.workingDir);
    if (!config) continue;
    const slot = deps.slots.getSlot(event.chatroomId, normalized, config.workingDir);
    if (slot && slot.state !== AGENT_SLOT_STATE.IDLE) continue;
    await startAgent(deps.start, {
      commandId: `${event._id}:${normalized}`,
      chatroomId: event.chatroomId,
      role: normalized,
      agentHarness: config.agentHarness as AgentHarness,
      model: config.model,
      workingDir: config.workingDir,
      reason: 'user.start',
      deadline: event.deadline,
      wantResume: false,
    });
  }
}

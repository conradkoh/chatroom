import type { AgentInfo } from '@opencode/client';

/**
 * True when an opencode agent can be driven directly by external callers.
 *
 * Subagents and hidden maintenance agents are not meant to be driven directly,
 * so they are excluded from selection and from the agent-list readiness check.
 */
export function isUsableAgent(agent: AgentInfo): boolean {
  return agent.mode !== 'subagent' && agent.hidden !== true;
}

/**
 * Selects an opencode agent from the provided list of available agents.
 *
 * Unusable agents (see `isUsableAgent`) are filtered out before selection.
 *
 * The 'build' agent is preferred because it is opencode's canonical generalist
 * base agent — chatroom roles compose on top of it. Role-specific selection is
 * intentionally out of scope; chatroom role behaviour comes from the session
 * instruction entry (see the agent service).
 *
 * @param agents - The list of agents returned by client.agent.list()
 * @returns The selected AgentInfo (never a subagent or hidden agent)
 * @throws If no usable primary agents are available
 */
export function selectAgent(agents: readonly AgentInfo[]): AgentInfo {
  const primaries = agents.filter(isUsableAgent);

  if (primaries.length === 0) {
    throw new Error('No usable opencode agent available (server returned 0 non-subagent agents)');
  }

  const buildAgent = primaries.find((a) => a.id === 'build' || a.name === 'build');
  return buildAgent ?? primaries[0];
}

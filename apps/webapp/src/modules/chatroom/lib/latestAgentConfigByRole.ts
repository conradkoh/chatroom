import type { AgentConfig } from '../types/machine';

/**
 * The newest saved config per role, keyed by lowercased role.
 *
 * `teamAgentConfigs` is the single source of truth for "last used" configuration, and a role can
 * have one row per machine. The most recently updated row wins. The sidebar and the chatroom
 * dashboard both resolve a role's harness and model this way, so the rule lives here once.
 */
export function getLatestAgentConfigByRole(
  configs: readonly AgentConfig[]
): Map<string, AgentConfig> {
  const latestByRole = new Map<string, AgentConfig>();
  for (const config of configs) {
    const key = config.role.toLowerCase();
    const existing = latestByRole.get(key);
    if (!existing || config.updatedAt > existing.updatedAt) {
      latestByRole.set(key, config);
    }
  }
  return latestByRole;
}

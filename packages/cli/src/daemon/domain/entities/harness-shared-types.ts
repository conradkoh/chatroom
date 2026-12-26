/** CLI-owned harness shared types — mirrors backend wire shapes without importing backend. */

export type HarnessSessionStatus = 'pending' | 'spawning' | 'active' | 'idle' | 'closed' | 'failed';

export interface HarnessAgent {
  name: string;
  mode: 'subagent' | 'primary' | 'all';
  model?: { providerID: string; modelID: string } | undefined;
  description?: string | undefined;
}

export interface HarnessProvider {
  providerID: string;
  name: string;
  models: { modelID: string; name: string }[];
}

export interface HarnessCapability {
  name: string;
  displayName: string;
  agents: HarnessAgent[];
  providers: HarnessProvider[];
  configSchema?: unknown | undefined;
}

/** Known agent harness identifiers used by the daemon. */
export type AgentHarness = string;

/** Harness identifiers that run in-process; mirrors the backend wire list. */
export const AGENT_HARNESSES = [
  'opencode-sdk',
  'pi-sdk',
  'cursor-sdk',
  'claude-sdk',
  'codex-sdk',
  'antigravity-sdk',
  'deepseek-sdk',
] as const;

/** True for an SDK harness that receives injected tasks. Unknown names are false. */
export function isNativeHarness(harness: string | null | undefined): boolean {
  return typeof harness === 'string' && (AGENT_HARNESSES as readonly string[]).includes(harness);
}

// fallow-ignore-file unused-file
/**
 * Agent-facing top-level CLI groups. Only the registration test reads this list.
 *
 * Mirror of `AGENT_COMMAND_GROUPS` in
 * `services/backend/prompts/cli/command-surface.ts`. The CLI does not import
 * that module (the prompt package is bundled separately, and the mirror must
 * not become a cross-package runtime dependency), so this copy is the authority
 * for the registration test: every name here must be registered under both
 * `chatroom <group>` and `chatroom breakout <group>`. When the backend list
 * changes, change this list in the same commit. The backend mirror and its snapshots
 * move in the following package, so this list leads until then.
 */
export const AGENT_COMMAND_GROUPS = [
  'get-next-task',
  'handoff',
  'notify-user',
  'plan',
  'grounding',
  'backlog',
  'task',
  'skill',
  'messages',
  'get-system-prompt',
  'get-role-guidance',
  'register-agent',
  'agentic-query',
  'generate-image',
  'generate-3d',
  'slice-image',
  'remove-image-background',
  'artifact',
  'document',
] as const;

export type AgentCommandGroup = (typeof AGENT_COMMAND_GROUPS)[number];

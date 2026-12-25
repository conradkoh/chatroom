/**
 * Pure scope policy for machine action stream entries.
 *
 * Ordering happens in independent scopes:
 * - chatroom entries share a room scope; config and ordinary starts use
 *   per-slot lanes so different roles can start concurrently, while other
 *   room entries act as room barriers;
 * - workspace entries serialize filesystem/git work for one working directory;
 * - machine admin entries run in the machine scope.
 *
 * The global stream `seq` is still assigned by Convex; this policy only picks
 * which local scope queue receives an entry after ingest.
 */

import type { ActionScopePolicy } from '../entities/machine-action-scoped-queue.js';
import type {
  AgentCommandStreamEntry,
  MachineActionStreamEntry,
} from '../entities/machine-action-stream.js';

const CHATROOM_SCOPE_PREFIX = 'chatroom:';
const WORKSPACE_SCOPE_PREFIX = 'workspace:';
const MACHINE_SCOPE = 'machine';

type RequestStartEntry = Omit<AgentCommandStreamEntry, 'command'> & {
  readonly command: Extract<AgentCommandStreamEntry['command'], { type: 'agent.requestStart' }>;
};

function normalizeWorkingDir(workingDir: string): string {
  return workingDir.trim().replace(/[/\\]+$/, '');
}

function chatroomScope(chatroomId: string): string {
  return `${CHATROOM_SCOPE_PREFIX}${chatroomId}`;
}

function workspaceScope(workingDir: string): string {
  return `${WORKSPACE_SCOPE_PREFIX}${normalizeWorkingDir(workingDir)}`;
}

/** Lane key shared by a chatroom role's configuration and ordinary starts in one directory. */
function slotLaneKey(chatroomId: string, role: string, workingDir: string): string {
  return `agent:${chatroomId}:${role.toLowerCase()}:${normalizeWorkingDir(workingDir)}`;
}

/** Ordinary starts run on a slot lane; restart-reason and team-switch starts are barriers. */
function requestStartScope(entry: RequestStartEntry): ActionScopePolicy {
  const command = entry.command;
  if (command.reason !== 'user.restart' && entry.teamSwitchChatroomId === undefined) {
    return {
      scopeKey: chatroomScope(command.chatroomId),
      laneKey: slotLaneKey(command.chatroomId, command.role, command.workingDir),
    };
  }
  return { scopeKey: chatroomScope(command.chatroomId) };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Forward-compatible routing for future non-chatroom entries on the stream. */
function nonChatroomScope(command: unknown): ActionScopePolicy {
  const raw = (command ?? {}) as { workingDir?: unknown; targetPath?: unknown };
  const path = stringValue(raw.workingDir) ?? stringValue(raw.targetPath);
  return path === undefined ? { scopeKey: MACHINE_SCOPE } : { scopeKey: workspaceScope(path) };
}

function commandEntryScope(entry: AgentCommandStreamEntry): ActionScopePolicy {
  if (entry.command.type === 'agent.requestStart') {
    return requestStartScope(entry as RequestStartEntry);
  }
  const chatroomId = (entry.command as { readonly chatroomId?: unknown }).chatroomId;
  if (typeof chatroomId === 'string') return { scopeKey: chatroomScope(chatroomId) };
  return nonChatroomScope(entry.command);
}

/** Classifies one machine action stream entry into its local scope and concurrency lane. */
export function classifyMachineActionScope(entry: MachineActionStreamEntry): ActionScopePolicy {
  if (entry.kind === 'agent_config') {
    const { chatroomId, role, workingDir } = entry.event;
    return {
      scopeKey: chatroomScope(chatroomId),
      laneKey: slotLaneKey(chatroomId, role, workingDir),
    };
  }
  if (entry.kind === 'task_change') {
    return { scopeKey: chatroomScope(entry.chatroomId) };
  }
  return commandEntryScope(entry);
}

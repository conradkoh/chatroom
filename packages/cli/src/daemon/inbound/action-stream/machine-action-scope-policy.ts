/**
 * Scope and lane policy for machine action stream entries.
 *
 * The global stream `seq` remains the ingest order. Entries are partitioned
 * into independent scopes so a slow or failing operation only blocks its own
 * chatroom/workspace/machine scope:
 * - chatroom entries preserve room ordering and allow per-slot concurrent lanes,
 * - workspace entries serialize filesystem/git work for one working directory,
 * - machine admin entries run in their own scope.
 */

import type {
  AgentCommandStreamEntry,
  MachineActionStreamEntry,
} from '../../domain/entities/machine-action-stream.js';

const CHATROOM_SCOPE_PREFIX = 'chatroom:';
const WORKSPACE_SCOPE_PREFIX = 'workspace:';
const MACHINE_SCOPE = 'machine';

/** One entry's scope and optional concurrency lane. No lane means a scope barrier. */
export interface ActionScopePolicy {
  readonly scopeKey: string;
  readonly laneKey?: string | undefined;
}

function normalizeWorkingDir(workingDir: string): string {
  return workingDir.trim().replace(/[/\\]+$/, '');
}

function chatroomScope(chatroomId: string): string {
  return `${CHATROOM_SCOPE_PREFIX}${chatroomId}`;
}

function workspaceScope(workingDir: string): string {
  return `${WORKSPACE_SCOPE_PREFIX}${normalizeWorkingDir(workingDir)}`;
}

function slotLane(chatroomId: string, role: string, workingDir: string): string {
  return `slot:${chatroomId}:${role.toLowerCase()}:${normalizeWorkingDir(workingDir)}`;
}

type RequestStartEntry = Omit<AgentCommandStreamEntry, 'command'> & {
  readonly command: Extract<AgentCommandStreamEntry['command'], { type: 'agent.requestStart' }>;
};

function requestStartScope(entry: RequestStartEntry): ActionScopePolicy {
  const command = entry.command;
  if (command.reason !== 'user.restart' && entry.teamSwitchChatroomId === undefined) {
    return {
      scopeKey: chatroomScope(command.chatroomId),
      laneKey: slotLane(command.chatroomId, command.role, command.workingDir),
    };
  }
  return { scopeKey: chatroomScope(command.chatroomId) };
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function nonChatroomScope(command: unknown): ActionScopePolicy {
  const raw = (command ?? {}) as { workingDir?: unknown; targetPath?: unknown };
  const path = stringOrUndefined(raw.workingDir) ?? stringOrUndefined(raw.targetPath);
  return path === undefined ? { scopeKey: MACHINE_SCOPE } : { scopeKey: workspaceScope(path) };
}

function commandEntryScope(entry: AgentCommandStreamEntry): ActionScopePolicy {
  if (entry.command.type === 'agent.requestStart') {
    return requestStartScope(entry as RequestStartEntry);
  }
  const command = entry.command as { readonly chatroomId?: unknown };
  if (typeof command.chatroomId === 'string') {
    return { scopeKey: chatroomScope(command.chatroomId) };
  }
  return nonChatroomScope(entry.command);
}

/** Classifies one machine action stream entry into its execution scope and lane. */
export function classifyMachineActionScope(entry: MachineActionStreamEntry): ActionScopePolicy {
  if (entry.kind === 'agent_config') {
    const { chatroomId, role, workingDir } = entry.event;
    return {
      scopeKey: chatroomScope(chatroomId),
      laneKey: slotLane(chatroomId, role, workingDir),
    };
  }
  if (entry.kind === 'task_change') {
    return { scopeKey: chatroomScope(entry.chatroomId) };
  }
  return commandEntryScope(entry);
}

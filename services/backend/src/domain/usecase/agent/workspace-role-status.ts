/**
 * Workspace-exact online classification for a role.
 *
 * The exact workspace status row wins. A legacy row (no workspace id) only
 * qualifies on the same machine and normalized directory. A stopping role is
 * temporarily blocked for start/preview, not reported as online.
 */

import { isChatroomAgentActivityOnline } from '@workspace/shared/domain/chatroom-agent-activity-status';

import { findWorkspaceRoleStatusRow } from './workspace-role-row';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';

export type WorkspaceRoleOnline = 'online' | 'stopping' | null;

type StatusRow = Pick<
  Doc<'chatroom_agentRoleStatusReadModel'>,
  'role' | 'workspaceId' | 'status' | 'machineId' | 'workingDir'
>;

// fallow-ignore-next-line complexity
export function classifyWorkspaceRoleStatus(input: {
  statusRows: readonly StatusRow[];
  role: string;
  workspaceId: Id<'chatroom_workspaces'>;
  machineId: string;
  workingDir: string;
}): WorkspaceRoleOnline {
  const row = findWorkspaceRoleStatusRow(input);
  if (!row || !isChatroomAgentActivityOnline(row.status)) return null;
  return row.status === 'stopping' ? 'stopping' : 'online';
}

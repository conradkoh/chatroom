/**
 * Workspace-exact status row selection: the exact workspace row wins, and a
 * legacy row (no workspace id) only qualifies on the same machine and
 * normalized directory. Shared by start classification and wake selection.
 */

import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';

type StatusRow = Pick<
  Doc<'chatroom_agentRoleStatusReadModel'>,
  'role' | 'workspaceId' | 'status' | 'machineId' | 'workingDir'
>;

export function findWorkspaceRoleStatusRow<T extends StatusRow>(input: {
  statusRows: readonly T[];
  role: string;
  workspaceId: Id<'chatroom_workspaces'>;
  machineId: string;
  workingDir: string;
}): T | undefined {
  const key = input.role.trim().toLowerCase();
  const rowsForRole = input.statusRows.filter((row) => row.role.trim().toLowerCase() === key);
  return (
    rowsForRole.find((candidate) => candidate.workspaceId === input.workspaceId) ??
    rowsForRole.find(
      (candidate) =>
        candidate.workspaceId === undefined &&
        candidate.machineId === input.machineId &&
        candidate.workingDir !== undefined &&
        normalizeWorkingDir(candidate.workingDir) === normalizeWorkingDir(input.workingDir)
    )
  );
}

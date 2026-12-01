import { AgentRoleLifecycleTag, sortAgentRolesByClass } from '@workspace/shared/domain/agent-role';
import type { TeamStructure, TeamStructureRole } from '@workspace/shared/domain/team-presets';

export interface WorkspaceAgentRole {
  role: string;
  lifecycle: AgentRoleLifecycleTag;
  optional: boolean;
  teamId: string | null;
}

const isUserIdentity = ({ role }: TeamStructureRole) => role.toLowerCase() === 'user';
const isEphemeral = ({ lifecycle }: TeamStructureRole) =>
  lifecycle === AgentRoleLifecycleTag.Ephemeral;
const isPermanent = (entry: TeamStructureRole) => !isEphemeral(entry);
const isResolved = (entry: TeamStructureRole | undefined): entry is TeamStructureRole =>
  entry !== undefined;

const toDirectoryEntry =
  (teamId: string | null) =>
  ({ role, lifecycle, optional }: TeamStructureRole): WorkspaceAgentRole => ({
    role,
    lifecycle,
    optional,
    teamId,
  });

/** Ephemeral entries in the agent sidebar's class order (planning → … → work), then by name. */
function orderEphemeralEntries(entries: readonly TeamStructureRole[]): TeamStructureRole[] {
  const entryByRole = new Map(entries.map((entry) => [entry.role, entry]));
  return sortAgentRolesByClass(entries.map(({ role }) => role))
    .map((role) => entryByRole.get(role))
    .filter(isResolved);
}

/** The authored role entries, or none when the team structure has not resolved. */
function getStructureRoles(
  teamStructure: TeamStructure | null | undefined
): readonly TeamStructureRole[] {
  return teamStructure ? teamStructure.roles : [];
}

function getStructureTeamId(teamStructure: TeamStructure | null | undefined): string | null {
  return teamStructure ? teamStructure.teamId : null;
}

/**
 * Builds the workspace agent directory from the static team structure only.
 *
 * Permanent roles keep the team's authored order; ephemeral roles follow the agent sidebar's
 * class order, so the All Agents modal and the sidebar present the same agents in the same order.
 */
export function getWorkspaceAgentRoles(
  teamStructure: TeamStructure | null | undefined
): WorkspaceAgentRole[] {
  const teamId = getStructureTeamId(teamStructure);
  const roles = getStructureRoles(teamStructure).filter((entry) => !isUserIdentity(entry));
  return [
    ...roles.filter(isPermanent).map(toDirectoryEntry(teamId)),
    ...orderEphemeralEntries(roles.filter(isEphemeral)).map(toDirectoryEntry(teamId)),
  ];
}

import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import type { AgentType } from '../../entities/agent';
import { getTeamStructure } from '../../entities/team-presets';
import { pickBestRoleStatusRow } from '../agent/pick-role-status-row';
import { getActiveTeamStructure } from '../team/active-team-structure';

type OperationalState = 'starting' | 'running' | 'stopped' | 'circuit_open';

export interface AgentViewRole {
  role: string;
  state: OperationalState;
  type: AgentType;
  machineId?: string | undefined;
  machineName?: string | undefined;
  lastSeenAt: number | null;
  lastSeenAction: string | null;
}

export interface AgentViewStatus {
  teamId: string;
  teamName: string;
  teamRoles: string[];
  agents: AgentViewRole[];
  hasHistory: boolean;
}

// fallow-ignore-next-line complexity
function toViewState(status: string | undefined): OperationalState {
  switch (status) {
    case 'starting':
      return 'starting';
    case 'waiting':
    case 'working':
      return 'running';
    case 'error':
      return 'circuit_open';
    default:
      return 'stopped';
  }
}

/**
 * Compatibility-shaped agent overview backed by the active static team
 * structure and the daemon-fed role status model. It intentionally does not
 * require a launch request, desired-config row, or runtime row for a role to
 * appear.
 */
// fallow-ignore-next-line complexity
export async function getAgentViewStatus(
  ctx: QueryCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }
): Promise<AgentViewStatus | null> {
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (!chatroom || chatroom.ownerId !== input.userId) return null;

  const active = await getActiveTeamStructure(ctx, input.chatroomId);
  const structure = active ? getTeamStructure({ teamId: active.teamStructureId }) : null;
  if (!structure) return null;

  const memberRoles = new Set(structure.roles.map(({ role }) => role.toLowerCase()));
  const allRows = await ctx.db
    .query('chatroom_agentRoleStatusReadModel')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .collect();
  // Departed roles are invisible before machine-label lookups.
  const rows = allRows.filter((row) => memberRoles.has(row.role.toLowerCase()));
  const rowsByRole = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.role.toLowerCase();
    const bucket = rowsByRole.get(key);
    if (bucket) bucket.push(row);
    else rowsByRole.set(key, [row]);
  }
  const rowByRole = new Map(
    [...rowsByRole].map(([role, bucket]) => [role, pickBestRoleStatusRow(bucket)] as const)
  );
  const machineIds = [...new Set(rows.flatMap((row) => (row.machineId ? [row.machineId] : [])))];
  const machines = await Promise.all(
    machineIds.map(async (machineId) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      return [machineId, machine?.alias ?? machine?.hostname] as const;
    })
  );
  const machineNames = new Map(machines.filter(([, name]) => name !== undefined));
  const hasHistory =
    (await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
      .first()) !== null;

  // fallow-ignore-next-line complexity
  const agents = structure.roles.map(({ role }): AgentViewRole => {
    const row = rowByRole.get(role.toLowerCase());
    return {
      role,
      state: toViewState(row?.status),
      type: (row?.agentType ?? 'remote') as AgentType,
      machineId: row?.machineId,
      machineName: row?.machineId ? machineNames.get(row.machineId) : undefined,
      lastSeenAt: row?.lastSeenAt ?? null,
      lastSeenAction: row?.lastSeenAction ?? null,
    };
  });

  return {
    teamId: structure.teamId,
    teamName: structure.teamName,
    teamRoles: structure.roles.map(({ role }) => role),
    agents,
    hasHistory,
  };
}

import { api } from '@workspace/backend/convex/_generated/api';
import type { Doc, Id } from '@workspace/backend/convex/_generated/dataModel';
import type { TeamStructure } from '@workspace/shared/domain/team-presets';
import { useSessionQuery, useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useMemo } from 'react';

import { useAgentConfigs } from './useAgentConfigs';
import { useChatroomTeam } from './useChatroomTeam';
import type { MachineInfo, AgentConfig, SendCommandFn } from '../types/machine';
import { dispatchAgentCommand } from '../utils/agentCommand';

export interface AgentRoleView {
  role: string;
  state: 'running' | 'stopped' | 'starting' | 'circuit_open';
  type: 'remote' | 'custom';
  machineId?: string;
  machineName?: string;
  model?: string;
}

export interface AgentPanelData {
  agents: AgentRoleView[];
  teamRoles: string[];
  machines: MachineInfo[];
  machineConfigs: AgentConfig[];
  isLoading: boolean;
  /** True while `agents.getViewStatus`, `agents.listStatus`, or the team structure query is pending. */
  isStatusLoading: boolean;
  teamStructure: TeamStructure | null | undefined;
  team: ReturnType<typeof useChatroomTeam>;
  sendCommand: SendCommandFn;
  teamId?: string;
  lifecycle: {
    teamId: string;
    teamName: string;
    expectedRoles: string[];
    participants: {
      role: string;
      lastSeenAt: number | null;
      lastSeenAction: string | null;
    }[];
    hasHistory: boolean | undefined;
  } | null;
  statusReadModel: AgentRoleStatusReadModel[] | undefined;
}

export type AgentRoleStatusReadModel = Pick<
  Doc<'chatroom_agentRoleStatusReadModel'>,
  | 'role'
  | 'roleKind'
  | 'status'
  | 'machineId'
  | 'lastSeenAt'
  | 'activeWork'
  | 'error'
  | 'projectedAt'
> & {
  /** From `agents.listStatus`: an active (pending, acknowledged or in_progress) task is assigned to this role. */
  hasAssignedTask: boolean;
};

// fallow-ignore-next-line complexity
export function useAgentPanelDataSubscriptions(
  chatroomId: string,
  options?: { loadConfigs?: boolean }
): AgentPanelData {
  const statusResult = useSessionQuery(api.agents.getViewStatus, {
    chatroomId: chatroomId as Id<'chatroom_rooms'>,
  });
  const statusReadModelResult = useSessionQuery(api.agents.listStatus, {
    chatroomId: chatroomId as Id<'chatroom_rooms'>,
  });
  const team = useChatroomTeam(chatroomId);

  const machineResult = useSessionQuery(api.machines.listMachines);

  const { configs: machineConfigs, isLoading: configsLoading } = useAgentConfigs(chatroomId, {
    enabled: options?.loadConfigs ?? false,
  });

  const sendCommandMutation = useSessionMutation(api.machines.sendCommand);
  const requestStart = useSessionMutation(api.agents.requestStart);
  const requestRestart = useSessionMutation(api.agents.requestRestart);
  const sendCommand = useCallback<SendCommandFn>(
    (command) =>
      dispatchAgentCommand(command, {
        requestStart,
        requestRestart,
        sendCommand: sendCommandMutation as unknown as SendCommandFn,
      }),
    [requestRestart, requestStart, sendCommandMutation]
  );

  const agents = useMemo<AgentRoleView[]>(() => statusResult?.agents ?? [], [statusResult?.agents]);

  const teamRoles = team.teamRoles;

  const allMachines = useMemo<MachineInfo[]>(
    () => (machineResult?.machines ?? []) as MachineInfo[],
    [machineResult?.machines]
  );

  const isStatusLoading =
    statusResult === undefined || statusReadModelResult === undefined || team.isLoading;
  const isLoading = isStatusLoading || machineResult === undefined || configsLoading;

  const lifecycle = team.structure
    ? {
        teamId: team.teamId ?? team.structure.teamId,
        teamName: team.teamName ?? team.structure.teamName,
        expectedRoles: team.teamRoles,
        participants: team.teamRoles
          .filter((role) => role.toLowerCase() !== 'user')
          .map((role) => {
            const row = statusReadModelResult?.find(
              (status) => status.role.toLowerCase() === role.toLowerCase()
            );
            return { role, lastSeenAt: row?.lastSeenAt ?? null, lastSeenAction: null };
          }),
        hasHistory: statusResult?.hasHistory,
      }
    : null;

  return {
    agents,
    teamRoles,
    machines: allMachines,
    machineConfigs,
    isLoading,
    isStatusLoading,
    teamStructure: team.structure,
    team,
    sendCommand,
    teamId: team.teamId,
    lifecycle,
    statusReadModel: statusReadModelResult?.map((row) => ({
      ...row,
      roleKind: row.roleKind === 'ephemeral' ? ('ephemeral' as const) : ('persistent' as const),
      machineId: row.machineId ?? undefined,
      lastSeenAt: row.lastSeenAt ?? undefined,
      activeWork: row.activeWork ?? undefined,
      projectedAt: row.projectedAt ?? 0,
      error: row.error ?? undefined,
    })),
  };
}

export { useAgentPanelData } from '../context/AgentPanelDataContext';

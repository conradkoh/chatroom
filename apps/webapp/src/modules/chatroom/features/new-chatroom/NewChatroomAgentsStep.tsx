'use client';

import { useCallback, useRef } from 'react';

import { TeamSelectorDropdown } from '../../components/AgentPanel/TeamSelectorDropdown';
import { SetupAgentTeamStep } from '../../components/setup/SetupAgentTeamStep';
import { setupSecondaryButtonClassName } from '../../components/setup/SetupStepLayout';
import { SetupWorkspaceLoadingPanel } from '../../components/setup/SetupWorkspaceLoadingPanel';
import { TeamSwitchConfirmDialog } from '../../components/team/TeamSwitchConfirmDialog';
import { useTeamConfigs } from '../../hooks/use-team-configs';
import { useAgentCommandSender } from '../../hooks/useAgentCommandSender';
import { useAgentConfigs } from '../../hooks/useAgentConfigs';
import { useChatroomTeam } from '../../hooks/useChatroomTeam';
import { useChatroomTeamSwitch } from '../../hooks/useChatroomTeamSwitch';
import type { UserMachine } from '../../types/machine';

import { InlineFeedback } from '@/components/inline-feedback';

interface NewChatroomAgentsStepProps {
  chatroomId: string;
  machineId: string;
  workingDir: string;
  connectedMachines: UserMachine[];
  /** Runs for "Open chatroom" and once every agent has started. */
  onDone: () => void;
}

type ChatroomTeamState = ReturnType<typeof useChatroomTeam>;

/** Mounted once the team has loaded, so the focus effect runs against the rendered controls. */
function AgentsStepContent({
  team,
  chatroomId,
  machineId,
  workingDir,
  connectedMachines,
  onDone,
}: NewChatroomAgentsStepProps & { team: ChatroomTeamState }) {
  const { configs: agentConfigs } = useAgentConfigs(chatroomId, { enabled: true });
  const sendCommand = useAgentCommandSender();
  const { teams, defaultTeamId } = useTeamConfigs();
  const teamSwitch = useChatroomTeamSwitch({ chatroomId });
  const teamTriggerRef = useRef<HTMLButtonElement>(null);

  const handleTeamChange = useCallback(
    (nextTeam: { id: string; name: string }) => {
      teamSwitch.requestSwitch({ teamStructureId: nextTeam.id, teamName: nextTeam.name });
    },
    [teamSwitch]
  );

  return (
    <>
      <SetupAgentTeamStep
        autoFocusFirstControl={true}
        bodyStart={
          <div className="space-y-2">
            <TeamSelectorDropdown
              teamName={team.teamName ?? ''}
              teamId={team.teamId}
              defaultTeamId={defaultTeamId}
              teams={teams}
              triggerRef={teamTriggerRef}
              disabled={teamSwitch.isBusy}
              onTeamChange={handleTeamChange}
            />
            <InlineFeedback
              feedback={teamSwitch.feedback ? { id: 0, ...teamSwitch.feedback } : null}
              data-testid="setup-team-switch-feedback"
              className="text-[10px] leading-4"
            />
          </div>
        }
        footerSecondary={
          <button type="button" onClick={onDone} className={setupSecondaryButtonClassName}>
            Open chatroom
          </button>
        }
        chatroomId={chatroomId}
        teamId={team.teamId}
        teamRoles={team.teamRoles}
        teamEntryPoint={team.entryPoint}
        participants={[]}
        machineId={machineId}
        workingDir={workingDir}
        machines={connectedMachines}
        isLoadingMachines={false}
        agentConfigs={agentConfigs}
        sendCommand={sendCommand}
        onAllAgentsStarted={onDone}
        onStartRequested={onDone}
      />
      <TeamSwitchConfirmDialog {...teamSwitch.dialogProps} finalFocusRef={teamTriggerRef} />
    </>
  );
}

/**
 * Step 3: configure and start the team's agents. The chatroom already exists at this point, so
 * the only exit is "Open chatroom". Cancel is not offered.
 */
export function NewChatroomAgentsStep(props: NewChatroomAgentsStepProps) {
  const team = useChatroomTeam(props.chatroomId);
  if (team.isLoading) {
    return <SetupWorkspaceLoadingPanel label="Loading team..." />;
  }
  return <AgentsStepContent {...props} team={team} />;
}

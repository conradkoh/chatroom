'use client';

import { TeamSelectorDropdown } from '../../../components/AgentPanel/TeamSelectorDropdown';
import type { TeamConfigEntry } from '../../../hooks/use-team-configs';

import { Input } from '@/components/ui/input';

export interface CreateBreakoutRoomFieldsProps {
  name: string;
  onNameChange: (value: string) => void;
  submitting: boolean;
  teamName: string;
  teamId: string | undefined;
  defaultTeamId: string;
  teams: readonly TeamConfigEntry[];
  onTeamChange: (team: TeamConfigEntry) => void | Promise<void>;
  machineName: string;
}

/** The editable part of a breakout create: name, team and the parent-workspace machine line. */
export function CreateBreakoutRoomFields({
  name,
  onNameChange,
  submitting,
  teamName,
  teamId,
  defaultTeamId,
  teams,
  onTeamChange,
  machineName,
}: CreateBreakoutRoomFieldsProps) {
  return (
    <>
      <div className="space-y-1">
        <label
          htmlFor="breakout-room-name"
          className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
        >
          Name
        </label>
        <Input
          id="breakout-room-name"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="Leave blank to auto-name"
          maxLength={100}
          disabled={submitting}
          aria-describedby="breakout-room-name-help"
        />
        <p id="breakout-room-name-help" className="text-[10px] text-chatroom-text-muted">
          Leave blank to auto-name
        </p>
      </div>

      <div className="space-y-1">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
          Team
        </span>
        <TeamSelectorDropdown
          teamName={teamName}
          teamId={teamId}
          defaultTeamId={defaultTeamId}
          teams={teams}
          onTeamChange={onTeamChange}
        />
        <p className="text-[10px] text-chatroom-text-muted">
          Defaults to the parent&apos;s team. Change it for this room only.
        </p>
      </div>

      <div className="space-y-1">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
          Machine
        </span>
        <p className="text-xs text-chatroom-text-primary">
          {machineName} · parent&apos;s primary workspace
        </p>
        <p className="text-[10px] text-chatroom-text-muted">
          Rooms run on the machine of the parent&apos;s primary workspace.
        </p>
      </div>
    </>
  );
}

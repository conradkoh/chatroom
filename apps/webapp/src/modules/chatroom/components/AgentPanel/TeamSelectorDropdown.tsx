'use client';

import { Check, ChevronDown } from 'lucide-react';
import { memo, useState, type RefObject } from 'react';

import type { TeamConfigEntry } from '../../hooks/use-team-configs';
import {
  ResponsivePickerShell,
  PickerSearch,
  PickerScrollBody,
  usePickerSearchState,
  filterPickerItems,
} from '../picker';

import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface TeamSelectorDropdownProps {
  teamName: string;
  teamId: string | undefined;
  teams: readonly TeamConfigEntry[];
  onTeamChange: (team: TeamConfigEntry) => void | Promise<void>;
  /** The trigger button, so a closed confirmation can return focus to it. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Busy while the guarded switch checks or commits. */
  disabled?: boolean;
}

/** Team picker — lives in its own row below the Agents header. Styled like AgentControls selects. */
export const TeamSelectorDropdown = memo(function TeamSelectorDropdown({
  teamName,
  teamId,
  teams,
  onTeamChange,
  triggerRef,
  disabled = false,
}: TeamSelectorDropdownProps) {
  // Only the room's assignment marks a team. A default here would mark a team
  // that does not back the agent list and swallow the click that fixes the room.
  const activeTeamId = teamId;
  const [open, setOpen] = useState(false);
  const { searchTerm, setSearchTerm, handleOpenChange } = usePickerSearchState(setOpen);

  const filteredTeams = filterPickerItems(
    teams,
    searchTerm,
    (team) => `${team.name} ${team.roles.join(' ')}`
  );

  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={handleOpenChange}
      title="Switch team"
      align="start"
      contentClassName="w-72"
      trigger={
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-busy={disabled}
          className={`w-full bg-chatroom-bg-tertiary border border-chatroom-border ${chatroomLabelClassName} text-chatroom-text-primary px-2 py-1.5 h-auto hover:border-chatroom-border-strong focus:outline-none focus:border-chatroom-accent flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed`}
          title="Switch team"
        >
          <span className="truncate">{teamName}</span>
          <ChevronDown size={10} className="ml-1 flex-shrink-0 text-chatroom-text-muted" />
        </button>
      }
    >
      <PickerSearch value={searchTerm} onChange={setSearchTerm} placeholder="Search teams…" />
      <PickerScrollBody maxHeightClassName="max-h-60">
        {filteredTeams.length === 0 ? (
          <p className="px-3 py-2 text-xs text-chatroom-text-muted">No teams found.</p>
        ) : (
          filteredTeams.map((teamData) => {
            const isActive = teamData.id === activeTeamId;
            return (
              <button
                key={teamData.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => {
                  // Close the popover/drawer first: no picker may sit under the confirmation.
                  handleOpenChange(false);
                  if (isActive) return;
                  // Fire-and-forget: the guarded controller owns busy, error and the dialog.
                  onTeamChange(teamData);
                }}
                className={cn(
                  'w-full text-left px-3 py-2.5 border-b border-chatroom-border last:border-b-0 transition-colors duration-100 flex items-center justify-between',
                  isActive ? 'bg-chatroom-accent/5' : 'hover:bg-chatroom-bg-hover'
                )}
              >
                <div className="min-w-0">
                  <div className={`${chatroomLabelClassName} text-chatroom-text-primary`}>
                    {teamData.name}
                  </div>
                  <div className="text-[10px] text-chatroom-text-secondary mt-0.5">
                    {teamData.roles.join(' · ')}
                  </div>
                </div>
                {isActive ? (
                  <Check size={12} className="text-chatroom-accent ml-2 shrink-0" />
                ) : null}
              </button>
            );
          })
        )}
      </PickerScrollBody>
    </ResponsivePickerShell>
  );
});

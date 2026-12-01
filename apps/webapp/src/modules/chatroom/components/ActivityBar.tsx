'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { Command, Files, FileText, MessagesSquare, Terminal } from 'lucide-react';
import { memo, useSyncExternalStore } from 'react';
import { SiGithub } from 'react-icons/si';
import { VscSourceControl } from 'react-icons/vsc';

import { ActivityBarItem } from './ActivityBarItem';
import { useChatroomWorkspace } from '../context/ChatroomWorkspaceContext';
import { useCommandDialogActions } from '../context/CommandDialogContext';
import {
  getCommandPaletteOpen,
  subscribeCommandPaletteOpen,
} from '../context/commandPaletteController';
import { BreakoutRoomsActivityBarItem } from '../features/breakout-rooms/components/BreakoutRoomsActivityBarItem';
import { ScheduledPromptsActivityBarItem } from '../features/scheduled-prompts/components/ScheduledPromptsActivityBarItem';

import { cn } from '@/lib/utils';

// ─── Types ────────────────────────────────────────────────────────────────────

export type ActivityView =
  | 'explorer'
  | 'messages'
  | 'documents'
  | 'source-control'
  | 'pull-requests'
  | 'processes'
  | 'breakout-rooms';

interface ActivityBarProps {
  /** Currently active view */
  activeView: ActivityView;
  /** Called when a view icon is clicked */
  onViewChange: (view: ActivityView) => void;
  /** Resolved parent whose rooms the breakout item counts; defaults to this chatroom. */
  parentChatroomId?: Id<'chatroom_rooms'>;
}

// ─── ActivityBar ──────────────────────────────────────────────────────────────

/**
 * Activity Bar component - VSCode-style icon sidebar.
 *
 * Views (top to bottom):
 * 1. Explorer   — file browser
 * 2. Messages   — chatroom messages
 * 3. Documents  — the room's generated documents
 * 4. Scheduled Prompts — scheduled prompts (Clock)
 * 5. Breakout Rooms — the parent's rooms, with attention/Docker state
 * 6. Source Control — git diff + history
 * 7. Pull Requests  — GitHub PR list
 * 8. Processes  — command launcher / process manager
 *
 * On mobile (hidden via CSS):
 * - Shows a command palette trigger at the bottom (Cmd+Shift+P equivalent)
 */
// fallow-ignore-next-line complexity
export const ActivityBar = memo(function ActivityBar({
  activeView,
  onViewChange,
  parentChatroomId,
}: ActivityBarProps) {
  const { chatroomId } = useChatroomWorkspace();
  const { toggleCommandPalette } = useCommandDialogActions();
  const paletteOpen = useSyncExternalStore(
    subscribeCommandPaletteOpen,
    getCommandPaletteOpen,
    () => false
  );

  return (
    <div
      data-testid="activity-bar"
      className="shrink-0 w-12 bg-chatroom-bg-surface border-r-2 border-chatroom-border-strong flex flex-col items-center pt-1"
    >
      <ActivityBarItem
        icon={<Files size={20} />}
        label="Explorer"
        isActive={activeView === 'explorer'}
        onClick={() => onViewChange('explorer')}
      />
      <ActivityBarItem
        icon={<MessagesSquare size={20} />}
        label="Messages"
        isActive={activeView === 'messages'}
        onClick={() => onViewChange('messages')}
      />
      <ActivityBarItem
        icon={<FileText size={20} />}
        label="Documents"
        isActive={activeView === 'documents'}
        onClick={() => onViewChange('documents')}
      />
      <ScheduledPromptsActivityBarItem chatroomId={chatroomId} />
      <BreakoutRoomsActivityBarItem
        parentChatroomId={parentChatroomId ?? (chatroomId as Id<'chatroom_rooms'>)}
        isActive={activeView === 'breakout-rooms'}
        onClick={() => onViewChange('breakout-rooms')}
      />
      <ActivityBarItem
        icon={<VscSourceControl size={20} />}
        label="Source Control"
        isActive={activeView === 'source-control'}
        onClick={() => onViewChange('source-control')}
      />
      <ActivityBarItem
        icon={<SiGithub size={20} />}
        label="Pull Requests"
        isActive={activeView === 'pull-requests'}
        onClick={() => onViewChange('pull-requests')}
      />
      <ActivityBarItem
        icon={<Terminal size={20} />}
        label="Processes"
        isActive={activeView === 'processes'}
        onClick={() => onViewChange('processes')}
      />

      {/* Spacer to push command palette to bottom */}
      <div className="flex-1" />

      {/* Command palette button (Cmd+Shift+P equivalent) */}
      <button
        className={cn(
          'relative w-full h-12 flex items-center justify-center cursor-pointer transition-colors duration-100',
          paletteOpen
            ? 'text-chatroom-text-primary'
            : 'text-chatroom-text-muted hover:text-chatroom-text-primary'
        )}
        onClick={() => toggleCommandPalette()}
        title="Command Palette"
      >
        <Command size={20} />
      </button>
    </div>
  );
});

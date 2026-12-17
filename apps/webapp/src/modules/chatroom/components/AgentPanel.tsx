'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  getPermanentRoleNames,
  getAgentRoleClass,
  isEphemeralAgentRole,
} from '@workspace/shared/domain/agent-role';
import type { TeamStructure } from '@workspace/shared/domain/team-presets';
import { ChevronRight, Users } from 'lucide-react';
import { useMemo, useState, memo, type RefObject } from 'react';

import { AgentClassIcon, getAgentRoleClassLabel } from './AgentPanel/agentClassIcon';
import { CommandQueuePanel } from './AgentPanel/CommandQueuePanel';
import { EphemeralAgentGroup } from './AgentPanel/EphemeralAgentGroup';
import { deriveEphemeralAgentGroups } from './AgentPanel/ephemeralAgentGroupDerivation';
import { RemoteAgentQuickActions } from './AgentPanel/RemoteAgentQuickActions';
import {
  ApplyTopFavoriteModelsButton,
  ApplyTopFavoritesFeedbackLine,
} from '../features/machine-config/components/ApplyTopFavoriteModelsButton';
import type { ApplyTopFavoritesFeedback } from '../features/machine-config/lib/topFavoriteModels';
import { AgentModelPresetControls } from '../features/model-presets/components/AgentModelPresetControls';
import type { TeamConfigEntry } from '../hooks/use-team-configs';
import type { AgentRoleStatusReadModel } from '../hooks/useAgentPanelData';
import { useAgentStatuses } from '../hooks/useAgentStatuses';
import type { AgentStatus } from '../hooks/useAgentStatuses';
import { useRelativeTime } from '../hooks/useRelativeTime';
import { getLatestAgentConfigByRole } from '../lib/latestAgentConfigByRole';
import { getCompactModelLabel, type AgentConfig } from '../types/machine';
import type { TeamLifecycle } from '../types/readiness';
import {
  getIndicatorClass,
  getLabelColorClass,
  getRowHighlightClass,
} from './AgentPanel/AgentStatusRow';
import { TeamSelectorDropdown } from './AgentPanel/TeamSelectorDropdown';
import { SIDEBAR_PREVIEW_LIMIT, SidebarSection } from './sidebar/SidebarSection';

import { InlineFeedback, type Feedback } from '@/components/inline-feedback';
import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

interface AgentPanelProps {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string | null | undefined;
  teamStructure: TeamStructure | null | undefined;
  lifecycle: TeamLifecycle | null | undefined;
  statusReadModel: AgentRoleStatusReadModel[] | undefined;
  teamName: string | undefined;
  teamId: string | undefined;
  defaultTeamId: string | undefined;
  teams: readonly TeamConfigEntry[] | undefined;
  onTeamChange: ((team: TeamConfigEntry) => void) | undefined;
  /** The team picker's trigger, so a closed confirmation can return focus to it. */
  teamTriggerRef?: RefObject<HTMLButtonElement | null>;
  /** True while the guarded team switch is checking or committing. */
  isTeamSwitchBusy?: boolean;
  /** Start-all/switch outcome shown directly under the team toolbar. */
  agentActionFeedback?: Feedback | null;
  onDismissAgentActionFeedback?: () => void;
  agentConfigs: AgentConfig[];
  /** Opens the single-agent config modal for this role (any agent row). */
  onOpenAgent: (role: string) => void;
  /** Opens Settings → Agents tab (sidebar "View all"). */
  onOpenAgents: () => void;
  hasRunningRemoteAgents: boolean;
  canStopRemoteAgents: boolean;
  onStartAllRemoteAgents: (() => void) | undefined;
  onStopAllRemoteAgents: (() => void) | undefined;
  onRestartAllRemoteAgents: (() => void) | undefined;
  isStoppingAgents: boolean;
  isStartingAllAgents: boolean;
  /** Start-all button element, so the favourites dialog can return focus to it. */
  startAllButtonRef?: RefObject<HTMLButtonElement | null>;
}

// ─── AgentSidebarRow ─────────────────────────────────────────────────────────

interface AgentSidebarRowProps {
  role: string;
  agentStatus: AgentStatus | undefined;
  agentConfig: AgentConfig | undefined;
  isLoadingStatuses: boolean;
  onOpen: (role: string) => void;
}

interface AgentSidebarInfoProps {
  role: string;
  agentConfig: AgentConfig | undefined;
  isLoadingStatuses: boolean;
  statusLabel: string;
  labelColorClass: string;
  lastSeenLabel: string;
}

const AgentSidebarInfo = memo(function AgentSidebarInfo({
  role,
  agentConfig,
  isLoadingStatuses,
  statusLabel,
  labelColorClass,
  lastSeenLabel,
}: AgentSidebarInfoProps) {
  return (
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-1.5">
        <div className="flex-1 min-w-0 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
          {role}
        </div>
        <AgentClassIcon role={role} />
      </div>
      <div className="text-[10px] font-bold uppercase tracking-wide">
        <span
          className={isLoadingStatuses ? 'text-chatroom-text-muted animate-pulse' : labelColorClass}
        >
          {isLoadingStatuses ? '...' : statusLabel}
        </span>
        <span className="text-chatroom-text-muted mx-1.5">·</span>
        <span className="text-chatroom-text-muted">{lastSeenLabel}</span>
      </div>
      {/* Always rendered, so every row is three lines: a role with no saved config shows —. */}
      <div className="text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted truncate">
        {agentConfig?.model ? getCompactModelLabel(agentConfig.model) : '—'}
      </div>
    </div>
  );
});

/** A single agent row in the AgentPanel sidebar. Extracted as a proper component so
 *  React can correctly reconcile keyed list items — keys must be on elements directly
 *  returned from `.map()`, not inside helper functions. */
// fallow-ignore-next-line complexity
const AgentSidebarRow = memo(function AgentSidebarRow({
  role,
  agentStatus,
  agentConfig,
  isLoadingStatuses,
  onOpen,
}: AgentSidebarRowProps) {
  const statusLabel = agentStatus?.statusLabel ?? 'OFFLINE';
  const lastSeenAt = agentStatus?.lastSeenAt ?? null;
  const statusVariant = agentStatus?.statusVariant ?? 'offline';
  const lastSeenLabel = useRelativeTime(lastSeenAt);
  const indicatorClass = getIndicatorClass(statusVariant);
  const labelColorClass = getLabelColorClass(statusVariant);

  return (
    <div className="border-b border-chatroom-border last:border-b-0">
      <div
        className={`flex items-center gap-3 p-3 cursor-pointer transition-all duration-100 hover:bg-chatroom-bg-hover ${getRowHighlightClass(statusVariant)}`}
        role="button"
        tabIndex={0}
        aria-label={`${role} (${getAgentRoleClassLabel(role)}): ${isLoadingStatuses ? 'Loading...' : statusLabel}. Click to configure.`}
        data-testid={`agent-sidebar-row-${role}`}
        data-agent-class={getAgentRoleClass(role) ?? ''}
        onClick={() => onOpen(role)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(role);
          }
        }}
      >
        {/* Status Indicator */}
        <div
          className={`w-2.5 h-2.5 flex-shrink-0 ${indicatorClass}`}
          role="status"
          aria-label={`Status: ${isLoadingStatuses ? 'Loading...' : statusLabel}`}
        />
        <AgentSidebarInfo
          role={role}
          agentConfig={agentConfig}
          isLoadingStatuses={isLoadingStatuses}
          statusLabel={statusLabel}
          labelColorClass={labelColorClass}
          lastSeenLabel={lastSeenLabel}
        />
        {/* View Indicator */}
        <div className="text-chatroom-text-muted">
          <ChevronRight size={14} />
        </div>
      </div>
    </div>
  );
});

// ─── AgentPanel ──────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
export const AgentPanel = memo(function AgentPanel({
  chatroomId,
  machineId,
  teamStructure,
  lifecycle,
  statusReadModel,
  teamName,
  teamId,
  defaultTeamId,
  teams,
  onTeamChange,
  teamTriggerRef,
  isTeamSwitchBusy,
  agentActionFeedback,
  onDismissAgentActionFeedback,
  agentConfigs,
  onOpenAgent,
  onOpenAgents,
  hasRunningRemoteAgents,
  canStopRemoteAgents,
  onStartAllRemoteAgents,
  onStopAllRemoteAgents,
  onRestartAllRemoteAgents,
  isStoppingAgents,
  isStartingAllAgents,
  startAllButtonRef,
}: AgentPanelProps) {
  const displayRoles = useMemo(() => {
    const base = teamStructure?.roles.map(({ role }) => role) ?? [];
    return base.filter((role) => role !== 'user');
  }, [teamStructure?.roles]);
  const permanentRoles = useMemo(() => getPermanentRoleNames(displayRoles), [displayRoles]);
  const ephemeralRoles = useMemo(
    () => displayRoles.filter((role) => isEphemeralAgentRole(role)),
    [displayRoles]
  );
  const rolesToShow = useMemo(
    () => [...permanentRoles, ...ephemeralRoles],
    [permanentRoles, ephemeralRoles]
  );
  const latestAgentConfigByRole = useMemo(
    () => getLatestAgentConfigByRole(agentConfigs),
    [agentConfigs]
  );

  const [applyFeedback, setApplyFeedback] = useState<ApplyTopFavoritesFeedback | null>(null);

  // Use hook to get derived agent statuses (lifecycle + event stream)
  const { agents: agentStatuses, isLoading: isLoadingStatuses } = useAgentStatuses(
    rolesToShow,
    statusReadModel
  );

  const hiddenPermanentRoleCount = Math.max(0, permanentRoles.length - SIDEBAR_PREVIEW_LIMIT);

  // Ephemeral rows render in class order (planning → exploration → review → work), then by
  // role name; the same order applies inside the disclosure and to the assigned-task rows.
  const ephemeralGroups = useMemo(
    () => deriveEphemeralAgentGroups(ephemeralRoles, agentStatuses, isLoadingStatuses),
    [ephemeralRoles, agentStatuses, isLoadingStatuses]
  );

  // Expansion is session-only: every load, remount and chatroom switch starts the single
  // ephemeral disclosure collapsed; nothing is persisted to storage.
  const [ephemeralExpanded, setEphemeralExpanded] = useState(false);
  const [ephemeralStateChatroomId, setEphemeralStateChatroomId] = useState(chatroomId);
  if (ephemeralStateChatroomId !== chatroomId) {
    setEphemeralStateChatroomId(chatroomId);
    setEphemeralExpanded(false);
  }

  const renderAgentRows = (roles: string[]) =>
    roles.map((role) => (
      <AgentSidebarRow
        key={role}
        role={role}
        agentStatus={agentStatuses.find((a) => a.role === role)}
        agentConfig={latestAgentConfigByRole.get(role.toLowerCase())}
        isLoadingStatuses={isLoadingStatuses}
        onOpen={onOpenAgent}
      />
    ));

  // Loading state
  if (lifecycle === undefined || teamStructure === undefined) {
    return (
      <SidebarSection.Root className="border-b-2 border-chatroom-border-strong overflow-hidden">
        <SidebarSection.Header
          title="Agents"
          count={0}
          icon={Users}
          iconClassName="text-chatroom-accent"
        />
        <SidebarSection.Loading>
          <ChatroomLoader size="md" />
        </SidebarSection.Loading>
      </SidebarSection.Root>
    );
  }

  return (
    <SidebarSection.Root className="border-b-2 border-chatroom-border-strong overflow-hidden flex flex-col">
      <SidebarSection.Header
        title="Agents"
        count={rolesToShow.length}
        icon={Users}
        iconClassName="text-chatroom-accent"
      />

      {/* Team selector — own row below the Agents header. Without a change handler the
          team is read-only. */}
      {onTeamChange && teams && defaultTeamId ? (
        <>
          <SidebarSection.Toolbar className="border-b-0 pb-1">
            <div className="flex-1 min-w-0">
              <TeamSelectorDropdown
                teamName={teamName ?? 'Select team'}
                teamId={teamId}
                teams={teams}
                onTeamChange={onTeamChange}
                triggerRef={teamTriggerRef}
                disabled={isTeamSwitchBusy}
              />
            </div>
            {teamStructure && (
              <div
                className="flex items-center gap-1.5 flex-shrink-0"
                data-testid="agent-team-actions"
              >
                <RemoteAgentQuickActions
                  hasRunningAgents={hasRunningRemoteAgents}
                  canStop={canStopRemoteAgents}
                  isStopping={isStoppingAgents}
                  onStart={onStartAllRemoteAgents}
                  onStop={onStopAllRemoteAgents}
                  onRestart={onRestartAllRemoteAgents}
                  disabled={isStartingAllAgents}
                  isStarting={isStartingAllAgents}
                  startButtonRef={startAllButtonRef}
                />
                <ApplyTopFavoriteModelsButton variant="icon" onFeedbackChange={setApplyFeedback} />
              </div>
            )}
          </SidebarSection.Toolbar>
          {teamStructure ? <AgentModelPresetControls disabled={isTeamSwitchBusy} /> : null}
          {agentActionFeedback ? (
            <InlineFeedback
              feedback={agentActionFeedback}
              onDismiss={onDismissAgentActionFeedback}
              data-testid="agent-action-feedback"
              className="mx-3 my-2 text-[10px] leading-4"
            />
          ) : null}
          <ApplyTopFavoritesFeedbackLine feedback={applyFeedback} className="px-3 py-1.5" />
        </>
      ) : teamName ? (
        <>
          <SidebarSection.Toolbar>
            <div
              data-testid="agent-team-read-only"
              aria-label={`Team ${teamName} (read-only)`}
              className={`w-full bg-chatroom-bg-tertiary border border-chatroom-border ${chatroomLabelClassName} text-chatroom-text-secondary px-2 py-1.5 flex items-center justify-between`}
            >
              <span className="truncate">{teamName}</span>
            </div>
          </SidebarSection.Toolbar>
          {agentActionFeedback ? (
            <InlineFeedback
              feedback={agentActionFeedback}
              onDismiss={onDismissAgentActionFeedback}
              data-testid="agent-action-feedback"
              className="mx-3 my-2 text-[10px] leading-4"
            />
          ) : null}
        </>
      ) : null}
      <CommandQueuePanel machineId={machineId} />
      {/* Agent rows — the right sidebar container scrolls, not this wrapper */}
      <div>
        {teamStructure === null ? (
          <SidebarSection.Empty>No team configured</SidebarSection.Empty>
        ) : (
          <>
            {renderAgentRows(permanentRoles.slice(0, SIDEBAR_PREVIEW_LIMIT))}
            {ephemeralRoles.length > 0 && (
              <>
                <EphemeralAgentGroup
                  total={ephemeralRoles.length}
                  counts={ephemeralGroups.counts}
                  expanded={ephemeralExpanded}
                  onToggle={() => setEphemeralExpanded(!ephemeralExpanded)}
                  memberCount={ephemeralGroups.memberRoles.length}
                >
                  {renderAgentRows(ephemeralGroups.memberRoles)}
                </EphemeralAgentGroup>
                {renderAgentRows(ephemeralGroups.outsideRoles)}
              </>
            )}
          </>
        )}
      </div>
      <SidebarSection.ViewMore count={hiddenPermanentRoleCount} onClick={onOpenAgents} />
    </SidebarSection.Root>
  );
});

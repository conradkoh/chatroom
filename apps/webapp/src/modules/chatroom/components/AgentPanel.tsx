'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getPermanentRoleNames, isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import type { TeamStructure } from '@workspace/shared/domain/team-presets';
import { ChevronRight, Users } from 'lucide-react';
import { useMemo, useState, memo, type RefObject } from 'react';

import { deriveAgentClassSections } from './AgentPanel/agentClassSections';
import { CommandQueuePanel } from './AgentPanel/CommandQueuePanel';
import { EphemeralAgentGroup } from './AgentPanel/EphemeralAgentGroup';
import { RemoteAgentQuickActions } from './AgentPanel/RemoteAgentQuickActions';
import {
  ApplyTopFavoriteModelsButton,
  ApplyTopFavoritesFeedbackLine,
} from '../features/machine-config/components/ApplyTopFavoriteModelsButton';
import type { ApplyTopFavoritesFeedback } from '../features/machine-config/lib/topFavoriteModels';
import type { TeamConfigEntry } from '../hooks/use-team-configs';
import type { AgentRoleStatusReadModel } from '../hooks/useAgentPanelData';
import { useAgentStatuses } from '../hooks/useAgentStatuses';
import type { AgentStatus } from '../hooks/useAgentStatuses';
import { useRelativeTime } from '../hooks/useRelativeTime';
import { getCompactModelLabel, type AgentConfig } from '../types/machine';
import type { TeamLifecycle } from '../types/readiness';
import {
  getIndicatorClass,
  getLabelColorClass,
  getRowHighlightClass,
} from './AgentPanel/AgentStatusRow';
import { TeamSelectorDropdown } from './AgentPanel/TeamSelectorDropdown';
import { SIDEBAR_PREVIEW_LIMIT, SidebarSection } from './sidebar/SidebarSection';

import { ChatroomLoader } from '@/components/ui/chatroom-loader';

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
  onTeamChange: ((team: TeamConfigEntry) => Promise<void>) | undefined;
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
      <div className="text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
        {role}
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
      {agentConfig?.model && (
        <div className="text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted truncate">
          {getCompactModelLabel(agentConfig.model)}
        </div>
      )}
    </div>
  );
});

/** A single agent row in the AgentPanel sidebar. Extracted as a proper component so
 *  React can correctly reconcile keyed list items — keys must be on elements directly
 *  returned from `.map()`, not inside helper functions. */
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
        aria-label={`${role}: ${isLoadingStatuses ? 'Loading...' : statusLabel}. Click to configure.`}
        data-testid={`agent-sidebar-row-${role}`}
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

/** Muted one-line class label above a class's rows. Not a control: never focusable. */
function AgentClassHeader({ label, testId }: { label: string; testId: string }) {
  return (
    <div
      data-testid={testId}
      className="truncate px-3 pt-2 pb-1 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted"
    >
      {label}
    </div>
  );
}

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
  const latestAgentConfigByRole = useMemo(() => {
    const map = new Map<string, AgentConfig>();
    for (const config of agentConfigs) {
      const key = config.role.toLowerCase();
      const existing = map.get(key);
      if (!existing || config.updatedAt > existing.updatedAt) {
        map.set(key, config);
      }
    }
    return map;
  }, [agentConfigs]);

  const [applyFeedback, setApplyFeedback] = useState<ApplyTopFavoritesFeedback | null>(null);

  // Use hook to get derived agent statuses (lifecycle + event stream)
  const { agents: agentStatuses, isLoading: isLoadingStatuses } = useAgentStatuses(
    rolesToShow,
    statusReadModel
  );

  const classSections = useMemo(
    () =>
      deriveAgentClassSections({
        roles: rolesToShow,
        agentStatuses,
        isLoadingStatuses,
        previewLimit: SIDEBAR_PREVIEW_LIMIT,
      }),
    [rolesToShow, agentStatuses, isLoadingStatuses]
  );
  const hiddenPermanentRoleCount = classSections.reduce(
    (total, section) => total + section.hiddenPermanentCount,
    0
  );

  // Expansion is session-only and per class. Every load, remount and chatroom switch starts
  // every class collapsed; nothing is persisted to storage.
  const [expandedClasses, setExpandedClasses] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );
  const [expansionChatroomId, setExpansionChatroomId] = useState(chatroomId);
  if (expansionChatroomId !== chatroomId) {
    setExpansionChatroomId(chatroomId);
    setExpandedClasses(new Set<string>());
  }
  const toggleClass = (key: string) =>
    setExpandedClasses((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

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
          team is read-only (a breakout room does not inherit a selector). */}
      {onTeamChange && teams && defaultTeamId ? (
        <>
          <SidebarSection.Toolbar>
            <div className="flex-1 min-w-0">
              <TeamSelectorDropdown
                teamName={teamName ?? 'Select team'}
                teamId={teamId}
                defaultTeamId={defaultTeamId}
                teams={teams}
                onTeamChange={onTeamChange}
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
          <ApplyTopFavoritesFeedbackLine feedback={applyFeedback} className="px-3 py-1.5" />
        </>
      ) : teamName ? (
        <SidebarSection.Toolbar>
          <div
            data-testid="agent-team-read-only"
            aria-label={`Team ${teamName} (read-only)`}
            className="w-full bg-chatroom-bg-tertiary border border-chatroom-border text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary px-2 py-1.5 flex items-center justify-between"
          >
            <span className="truncate">{teamName}</span>
          </div>
        </SidebarSection.Toolbar>
      ) : null}
      <CommandQueuePanel machineId={machineId} />
      {/* Agent rows — the right sidebar container scrolls, not this wrapper */}
      <div>
        {teamStructure === null ? (
          <SidebarSection.Empty>No team configured</SidebarSection.Empty>
        ) : (
          classSections.map((section) => (
            <div
              key={section.key}
              data-testid={`agent-class-${section.key}`}
              className="border-b border-chatroom-border last:border-b-0"
            >
              <AgentClassHeader
                label={section.label}
                testId={`agent-class-header-${section.key}`}
              />
              {renderAgentRows([...section.permanentRoles])}
              {section.ephemeral.memberRoles.length > 0 ? (
                <EphemeralAgentGroup
                  total={section.ephemeralTotal}
                  counts={section.ephemeral.counts}
                  expanded={expandedClasses.has(section.key)}
                  onToggle={() => toggleClass(section.key)}
                  memberCount={section.ephemeral.memberRoles.length}
                >
                  {renderAgentRows([...section.ephemeral.memberRoles])}
                </EphemeralAgentGroup>
              ) : null}
              {renderAgentRows([...section.ephemeral.outsideRoles])}
            </div>
          ))
        )}
      </div>
      <SidebarSection.ViewMore count={hiddenPermanentRoleCount} onClick={onOpenAgents} />
    </SidebarSection.Root>
  );
});

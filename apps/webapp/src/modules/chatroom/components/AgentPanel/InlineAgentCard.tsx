'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import type { ChatroomAgentActivityVariant } from '@workspace/shared/domain/chatroom-agent-activity-status';
import { deriveChatroomAgentActivityVariant } from '@workspace/shared/domain/chatroom-agent-activity-status';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { AlertCircle } from 'lucide-react';
import React, { memo, useState, useMemo, useEffect, useRef } from 'react';

import type { AgentConfig, AgentHarness, MachineInfo } from '../../types/machine';
import { getMachineDisplayName } from '../../types/machine';
import { useAgentControls } from '../AgentControls';
import { useAgentControlData } from './AgentControlDataContext';
import { AgentControlsSection } from './AgentControlsSection';
import { AgentRestartStatsModal } from './AgentRestartStatsModal';
import { AgentStatusRow, getLabelColorClass, formatLastSeen } from './AgentStatusRow';
import {
  useWorkspaceAgentConfig,
  useWorkspaceAgentStatus,
  type WorkspaceAgentStatus,
} from '../../hooks/useWorkspaceAgentQueries';
import { useChatroomWorkspaces } from '../../workspace/hooks/useChatroomWorkspaces';
import type { SetupPresetOverride } from '../setup/setupPresetApply';

import { getDaemonStartCommand } from '@/lib/environment';
import { useCurrentUser } from '@/modules/auth/AuthProvider';

// Re-export helpers that are still imported from this file elsewhere
export { formatLastSeen } from './AgentStatusRow';

// ─── Helper functions ────────────────────────────────────────────────────────

/** Resolves machine display name (alias or hostname) from connected machines by machineId. */
export function resolveMachineHostname(
  machineId: string | undefined,
  machines: MachineInfo[]
): string | undefined {
  if (!machineId) return undefined;
  const machine = machines.find((m) => m.machineId === machineId);
  return machine ? getMachineDisplayName(machine) : undefined;
}

/**
 * Whether a card may be filled from the default harness. The setup wizard must start the permanent
 * roles, so it fills them. An opt-in (ephemeral) wizard card stays unconfigured until a saved
 * snapshot, the team config, a favourite or the user picks one: the Start batch starts configured
 * roles only. The room panel starts a role only on an explicit per-card action, so it fills every
 * role, ephemeral included.
 */
function isDefaultHarnessAllowed(role: string, setupMode: boolean): boolean {
  return !(setupMode && isEphemeralAgentRole(role));
}

/** Status errors that show inline: gateway errors and spawn failures. */
function isInlineStatusMessage(message: string): boolean {
  return message.startsWith('AI Gateway ') || message.includes('Failed to spawn agent:');
}

// ─── InlineAgentCard ─────────────────────────────────────────────────────────

export interface InlineAgentCardProps {
  role: string;
  /** All agent roles in the workspace (for shared restart stats modal). */
  allRoles: string[];
  lastSeenAt?: number | null;
  statusLabel?: string;
  statusVariant?: ChatroomAgentActivityVariant;
  prompt: string;
  chatroomId: string;
  workspaceId?: string;
  /** Pre-fetched restart summary from parent batch query.
   * When provided, InlineAgentCard skips its own per-card subscription.
   * Uses 3h/3d time ranges for consistency with AgentRestartChart (default 3d view).
   */
  restartSummary?: { count3h: number; count3d: number } | null;
  /** Setup wizard: lock machine/workspace and hide per-agent start controls. */
  setupMode?: boolean;
  lockedMachineId?: string;
  lockedWorkingDir?: string;
  /** Setup wizard: the locked machine's harness list is still loading. */
  harnessesLoading?: boolean;
  onSetupConfigChange?: (harness: AgentHarness | null, model: string | null) => void;
  /** Setup mode only: preset-picked harness and model for this card. Applied once per nonce. */
  setupPresetOverride?: SetupPresetOverride;
  teamId?: string;
}

interface AgentCardRestartSectionProps {
  restartSummary: { count3h: number; count3d: number };
  statsMachineId: string | null;
  statsOpen: boolean;
  onOpenStats: () => void;
  onCloseStats: () => void;
  allRoles: string[];
  role: string;
  chatroomId: string;
  defaultModel?: string;
}

const AgentCardRestartSection = memo(function AgentCardRestartSection({
  restartSummary,
  statsMachineId,
  statsOpen,
  onOpenStats,
  onCloseStats,
  allRoles,
  role,
  chatroomId,
  defaultModel,
}: AgentCardRestartSectionProps) {
  return (
    <>
      <div className="mt-2 pt-2 border-t border-chatroom-border flex items-center gap-2">
        <span className="text-[9px] font-bold uppercase tracking-widest text-chatroom-text-muted flex-shrink-0">
          Restarts
        </span>
        <span className="text-[10px] text-chatroom-text-secondary">
          <span className="font-bold text-chatroom-text-primary">{restartSummary.count3h}</span>
          <span className="text-chatroom-text-muted"> in 3h</span>
          <span className="mx-1.5 text-chatroom-border-strong">·</span>
          <span className="font-bold text-chatroom-text-primary">{restartSummary.count3d}</span>
          <span className="text-chatroom-text-muted"> in 3d</span>
        </span>
        {statsMachineId && (
          <button
            type="button"
            onClick={onOpenStats}
            className="ml-auto text-[9px] font-bold uppercase tracking-widest text-chatroom-accent hover:text-chatroom-text-primary transition-colors flex-shrink-0"
          >
            View Stats →
          </button>
        )}
      </div>
      {statsMachineId && (
        <AgentRestartStatsModal
          isOpen={statsOpen}
          onClose={onCloseStats}
          roles={allRoles}
          defaultRole={role}
          machineId={statsMachineId}
          chatroomId={chatroomId}
          defaultModel={defaultModel}
        />
      )}
    </>
  );
});

/** Compact always-visible agent row with tabs for inline remote config editing. */
export const InlineAgentCard = memo(function InlineAgentCard({
  role,
  allRoles,
  lastSeenAt,
  statusLabel,
  statusVariant,
  prompt,
  chatroomId,
  workspaceId,
  restartSummary: restartSummaryProp,
  setupMode = false,
  lockedMachineId,
  lockedWorkingDir,
  harnessesLoading,
  onSetupConfigChange,
  setupPresetOverride,
  teamId,
}: InlineAgentCardProps) {
  const { machines, agentConfigs: fallbackAgentConfigs, sendCommand } = useAgentControlData();
  const { config: workspaceConfig, isLoading: isWorkspaceConfigLoading } = useWorkspaceAgentConfig(
    workspaceId ?? null,
    role
  );
  const { status: workspaceStatus } = useWorkspaceAgentStatus(workspaceId ?? null, role);
  const { workspaces: chatroomWorkspaces, isLoading: chatroomWorkspacesLoading } =
    useChatroomWorkspaces(chatroomId);
  const workspaceMachine = workspaceConfig?.machineId
    ? machines.find((machine) => machine.machineId === workspaceConfig.machineId)
    : undefined;
  const workspaceAgentConfig = useMemo<AgentConfig | null>(() => {
    if (
      !workspaceConfig ||
      !workspaceConfig.machineId ||
      !workspaceConfig.agentHarness ||
      !workspaceConfig.workingDir
    ) {
      return null;
    }
    return {
      machineId: workspaceConfig.machineId,
      hostname: workspaceMachine?.hostname ?? 'Unknown',
      alias: workspaceMachine?.alias,
      role: workspaceConfig.role,
      agentType: workspaceConfig.agentHarness as AgentHarness,
      workingDir: workspaceConfig.workingDir,
      model: workspaceConfig.model ?? undefined,
      availableHarnesses: workspaceMachine?.availableHarnesses ?? [],
      updatedAt: workspaceConfig.updatedAt,
    };
  }, [workspaceConfig, workspaceMachine]);
  const agentConfigs = useMemo(
    () =>
      workspaceId ? (workspaceAgentConfig ? [workspaceAgentConfig] : []) : fallbackAgentConfigs,
    [fallbackAgentConfigs, workspaceAgentConfig, workspaceId]
  );
  const statusValue = workspaceStatus?.status;
  const resolvedStatusVariant = statusValue
    ? deriveChatroomAgentActivityVariant(statusValue)
    : (statusVariant ?? 'offline');
  const resolvedStatusLabel = statusValue
    ? statusLabelForWorkspaceStatus(statusValue)
    : (statusLabel ?? 'OFFLINE');
  const resolvedLastSeenAt = workspaceStatus?.lastSeenAt ?? lastSeenAt;
  const statusErrorMessage = workspaceStatus?.error?.message?.trim();
  const inlineErrorMessage =
    statusErrorMessage && isInlineStatusMessage(statusErrorMessage)
      ? statusErrorMessage
      : undefined;

  const roleConfig = agentConfigs.find((c) => c.role.toLowerCase() === role.toLowerCase());
  const defaultHarnessAllowed = isDefaultHarnessAllowed(role, setupMode);
  const controls = useAgentControls({
    role,
    chatroomId,
    workspaceId,
    configurationLoading: isWorkspaceConfigLoading,
    connectedMachines: machines,
    agentConfigs,
    sendCommand,
    teamConfigModel: roleConfig?.model,
    teamConfigHarness: roleConfig?.agentType,
    teamConfigMachineId: roleConfig?.machineId,
    runtimeIsRunning: workspaceStatus?.isRunning ?? false,
    chatroomWorkspaces,
    chatroomWorkspacesLoading,
    lockedMachineId,
    lockedWorkingDir,
    defaultHarnessAllowed,
    harnessesLoading,
    setupPresetOverride,
    teamId,
  });

  const onSetupConfigChangeRef = useRef(onSetupConfigChange);
  onSetupConfigChangeRef.current = onSetupConfigChange;

  useEffect(() => {
    if (!setupMode) return;
    onSetupConfigChangeRef.current?.(controls.selectedHarness, controls.selectedModel);
  }, [setupMode, controls.selectedHarness, controls.selectedModel]);

  const linkedMachineIds = useMemo(() => {
    const s = new Set<string>();
    for (const ws of chatroomWorkspaces) {
      if (ws.machineId) s.add(ws.machineId);
    }
    return s;
  }, [chatroomWorkspaces]);

  const ownerUserId = useCurrentUser()?._id;
  const daemonStartCommand = ownerUserId === undefined ? '' : getDaemonStartCommand(ownerUserId);

  // Resolve machineId from agentConfigs for restart stats query (used for machine-specific stats modal)
  const statsMachineId = useMemo(() => {
    const config = agentConfigs.find((c) => c.role.toLowerCase() === role.toLowerCase());
    return config?.machineId ?? null;
  }, [agentConfigs, role]);

  const [statsOpen, setStatsOpen] = useState(false);

  // Always call the hook (Rules of Hooks), but skip the subscription when
  // a pre-fetched restart summary is provided by the parent batch query.
  const ownRestartSummary = useSessionQuery(
    api.machines.getAgentRestartSummaryByRole,
    restartSummaryProp != null
      ? 'skip'
      : {
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          role,
        }
  );
  const restartSummary = restartSummaryProp ?? ownRestartSummary;

  return (
    <div
      className="border-b border-chatroom-border last:border-b-0 px-4 py-3 flex items-stretch gap-3"
      /* Force WebKit compositing layer flush to prevent Safari ghost rendering */
      style={{ backfaceVisibility: 'hidden' }}
    >
      {/* Column 1: Agent details + tabs + tab content (stretches) */}
      <div className="flex flex-col min-w-0 flex-1">
        {/* Card header: role + status + last seen */}
        <div className="mb-2 min-w-0">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <AgentStatusRow role={role} variant={resolvedStatusVariant} />
            <div className="flex items-center flex-shrink-0 min-w-0">
              <span
                className={
                  'text-[10px] font-bold uppercase tracking-wide truncate ' +
                  getLabelColorClass(resolvedStatusVariant)
                }
              >
                {resolvedStatusLabel}
              </span>
              <span className="text-[10px] font-bold text-chatroom-text-muted mx-1.5">·</span>
              <span className="text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted whitespace-nowrap">
                {formatLastSeen(resolvedLastSeenAt)}
              </span>
            </div>
          </div>
          {inlineErrorMessage ? (
            <div
              role="alert"
              data-testid="agent-status-error"
              className="mt-2 flex items-start gap-1.5 border border-chatroom-status-error/40 bg-chatroom-status-error/10 px-2 py-1.5 text-[10px] leading-snug text-chatroom-status-error"
            >
              <AlertCircle className="mt-px size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words line-clamp-5 xl:line-clamp-4">
                {inlineErrorMessage}
              </span>
            </div>
          ) : null}
        </div>

        <AgentControlsSection
          controls={controls}
          daemonStartCommand={daemonStartCommand}
          chatroomId={chatroomId}
          role={role}
          prompt={prompt}
          linkedMachineIds={linkedMachineIds}
          initialTab={workspaceConfig?.type === 'custom' ? 'custom' : 'remote'}
          setupMode={setupMode}
        />

        {restartSummary && (
          <AgentCardRestartSection
            restartSummary={restartSummary}
            statsMachineId={statsMachineId}
            statsOpen={statsOpen}
            onOpenStats={() => setStatsOpen(true)}
            onCloseStats={() => setStatsOpen(false)}
            allRoles={allRoles}
            role={role}
            chatroomId={chatroomId}
            defaultModel={
              roleConfig?.agentType && roleConfig?.model
                ? `${roleConfig.agentType}/${roleConfig.model}`
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
});

function statusLabelForWorkspaceStatus(status: WorkspaceAgentStatus['status']): string {
  switch (status) {
    case 'starting':
      return 'STARTING';
    case 'waiting':
      return 'WAITING';
    case 'working':
      return 'WORKING';
    case 'stopping':
      return 'STOPPING';
    case 'error':
      return 'OFFLINE (ERROR)';
    case 'offline':
      return 'OFFLINE';
  }
}

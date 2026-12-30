'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getPermanentRoleNames, isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import { Loader2, Play } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  describeSetupPresetResult,
  isSetupPresetModified,
  partitionSetupPresetEntries,
  type SetupPresetEntryInput,
  type SetupPresetOverride,
} from './setupPresetApply';
import { SetupPresetSection, type SetupPresetSummaryModel } from './SetupPresetSection';
import { setupStartBlockMessage, type SetupStartBlock } from './setupStartBlockMessage';
import { SetupStepFooter, SetupStepLayout, setupPrimaryButtonClassName } from './SetupStepLayout';
import { SetupWorkspaceLoadingPanel } from './SetupWorkspaceLoadingPanel';
import { useAgentModelPresetApply } from '../../features/model-presets/hooks/useAgentModelPresetApply';
import {
  useAgentModelPresets,
  type AgentModelPresetTarget,
} from '../../features/model-presets/hooks/useAgentModelPresets';
import type {
  AgentModelPresetPreviewResult,
  AgentModelPresetPreviewSlot,
} from '../../features/model-presets/types/modelPresets';
import type {
  MachineInfo,
  UserMachine,
  AgentConfig,
  SendCommandFn,
  AgentHarness,
} from '../../types/machine';
import { getMachineDisplayName } from '../../types/machine';
import { getFailedAgentRoles } from '../../utils/agentBulkStart';
import { startAgentsBatch } from '../../utils/agentStart';
import { countJoinedRoles } from '../../utils/countJoinedRoles';
import { useChatroomWorkspaces } from '../../workspace/hooks/useChatroomWorkspaces';
import { AgentControlDataProvider } from '../AgentPanel/AgentControlDataContext';
import { InlineAgentCard } from '../AgentPanel/InlineAgentCard';

import { useMachineCapabilities } from '@/hooks/useMachineCapabilities';
import { useMachineModels } from '@/hooks/useMachineModels';
import { normalizeWorkspaceWorkingDir } from '@/lib/workspaceIdentifier';

/** The locked machine's display name, or its id while the machine is not in the connected list. */
function machineNameFor(machine: MachineInfo | null, machineId: string): string {
  return machine ? getMachineDisplayName(machine) : machineId;
}

interface SelectedSetupPreset {
  presetId: string;
  name: string;
}

type SetupPresetPlanOutcome =
  | { kind: 'loaded'; plan: AgentModelPresetPreviewResult }
  | { kind: 'error' }
  | { kind: 'unavailable'; message: string };

/**
 * Reads one preset apply plan for the setup pick and reports the outcome once.
 * Keyed by the parent's plan nonce, so Retry remounts it and reloads the plan.
 * A loaded plan is reported only after both machine catalogs have loaded.
 */
function SetupPresetPlanApplier({
  target,
  presetId,
  catalogsLoaded,
  onOutcome,
}: {
  target: AgentModelPresetTarget;
  presetId: string;
  catalogsLoaded: boolean;
  onOutcome: (outcome: SetupPresetPlanOutcome) => void;
}) {
  const { plan, unavailableMessage } = useAgentModelPresetApply({
    target,
    presetId: presetId as Id<'chatroom_agentModelPresets'>,
  });
  const reportedRef = useRef(false);
  const onOutcomeRef = useRef(onOutcome);
  onOutcomeRef.current = onOutcome;

  useEffect(() => {
    if (reportedRef.current) return;
    if (plan?.unavailable) {
      reportedRef.current = true;
      onOutcomeRef.current({ kind: 'unavailable', message: plan.unavailable.message });
      return;
    }
    if (!plan && unavailableMessage) {
      reportedRef.current = true;
      onOutcomeRef.current({ kind: 'error' });
      return;
    }
    if (!plan || !catalogsLoaded) return;
    reportedRef.current = true;
    onOutcomeRef.current({ kind: 'loaded', plan });
  }, [plan, unavailableMessage, catalogsLoaded]);

  return null;
}

interface Participant {
  role: string;
  lastSeenAt?: number | null;
}

interface SetupAgentTeamStepProps {
  chatroomId: string;
  teamId?: string;
  teamRoles: string[];
  teamEntryPoint?: string;
  participants: Participant[];
  machineId: string;
  workingDir: string;
  machines: UserMachine[];
  isLoadingMachines: boolean;
  agentConfigs: AgentConfig[];
  sendCommand: SendCommandFn;
  onAllAgentsStarted: () => void;
  /** Omit when the step cannot go back (for example, the chatroom already exists). */
  onBack?: () => void;
  /** Called after every agent in the batch started without error. */
  onStartRequested?: () => void;
  /** Rendered first in the body, above the workspace card. */
  bodyStart?: ReactNode;
  /** Left side of the footer, for example "Open chatroom". */
  footerSecondary?: ReactNode;
  /** Passed to the layout. True focuses the first control on mount. */
  autoFocusFirstControl: boolean;
}

// fallow-ignore-next-line complexity
export const SetupAgentTeamStep = memo(function SetupAgentTeamStep({
  chatroomId,
  teamId,
  teamRoles,
  teamEntryPoint: _teamEntryPoint,
  participants,
  machineId,
  workingDir,
  machines,
  isLoadingMachines,
  agentConfigs,
  sendCommand,
  onAllAgentsStarted,
  onBack,
  onStartRequested,
  bodyStart,
  footerSecondary,
  autoFocusFirstControl,
}: SetupAgentTeamStepProps) {
  const [isStartingAll, setIsStartingAll] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [startBlock, setStartBlock] = useState<SetupStartBlock | null>(null);
  const [roleConfigs, setRoleConfigs] = useState<
    Map<string, { harness: AgentHarness; model: string }>
  >(() => new Map());
  const [pendingPreset, setPendingPreset] = useState<SelectedSetupPreset | null>(null);
  const [failedPreset, setFailedPreset] = useState<SelectedSetupPreset | null>(null);
  const [planNonce, setPlanNonce] = useState(0);
  const [appliedPreset, setAppliedPreset] = useState<SelectedSetupPreset | null>(null);
  const [appliedEntries, setAppliedEntries] = useState<
    readonly { role: string; agentHarness: string; model: string }[]
  >([]);
  const [presetOverrides, setPresetOverrides] = useState<Map<string, SetupPresetOverride>>(
    () => new Map()
  );
  const [presetSummary, setPresetSummary] = useState<SetupPresetSummaryModel | null>(null);
  const presetNonceRef = useRef(0);

  // Harnesses are only known once the machine's capabilities load. Cards wait for them, so the
  // favourite default and the initial selection never run against an empty harness list.
  const {
    availableHarnesses: reportedHarnesses,
    harnessVersions,
    isLoading: harnessesLoading,
  } = useMachineCapabilities(machineId);
  const lockedMachine = useMemo<MachineInfo | null>(() => {
    const base = machines.find((m) => m.machineId === machineId);
    if (!base) return null;
    return { ...base, availableHarnesses: reportedHarnesses, harnessVersions };
  }, [machines, machineId, reportedHarnesses, harnessVersions]);

  const machine = lockedMachine;

  // Same machine the cards read, so the block can name a machine-level cause instead of roles the
  // user cannot configure. Convex dedupes this subscription against the cards' own.
  const { availableModels: modelsByHarness, isLoading: modelsLoading } =
    useMachineModels(machineId);

  // Readiness (joinedCount, allJoined, the Start gate) is computed from permanent roles only.
  // Ephemeral roles get cards and start when configured, but never block the wizard.
  // `user` is not a team agent. getPermanentRoleNames would treat an unknown name as permanent,
  // so it is excluded explicitly. Retired roles are already dropped by getPermanentRoleNames,
  // and isEphemeralAgentRole is false for both `user` and retired names.
  const persistentTeamRoles = useMemo(
    () => getPermanentRoleNames(teamRoles).filter((role) => role !== 'user'),
    [teamRoles]
  );
  const ephemeralTeamRoles = useMemo(
    () => teamRoles.filter((role) => isEphemeralAgentRole(role)),
    [teamRoles]
  );
  // Permanent cards first, then ephemeral cards (mirrors AgentPanel).
  const rolesToShow = useMemo(
    () => [...persistentTeamRoles, ...ephemeralTeamRoles],
    [persistentTeamRoles, ephemeralTeamRoles]
  );

  // Preset target: the workspace row for the locked machine and folder, latest registered
  // first. The list read is consumed only; setup never writes or applies a preset.
  const { workspaces, isLoading: workspacesLoading } = useChatroomWorkspaces(chatroomId);
  const resolvedWorkspace = useMemo(() => {
    const wantedDir = normalizeWorkspaceWorkingDir(workingDir);
    const matches = workspaces.filter(
      (ws) =>
        ws.machineId === machineId && normalizeWorkspaceWorkingDir(ws.workingDir) === wantedDir
    );
    const sorted = [...matches].sort((a, b) => (b.registeredAt ?? 0) - (a.registeredAt ?? 0));
    return sorted[0] ?? null;
  }, [workspaces, machineId, workingDir]);
  const presetTarget = useMemo<AgentModelPresetTarget | null>(
    () =>
      resolvedWorkspace?._registryId
        ? {
            chatroomId: chatroomId as Id<'chatroom_rooms'>,
            workspaceId: resolvedWorkspace._registryId as Id<'chatroom_workspaces'>,
          }
        : null,
    [chatroomId, resolvedWorkspace]
  );
  const presetList = useAgentModelPresets(presetTarget);
  const presetSectionState = !presetTarget
    ? workspacesLoading
      ? 'loading'
      : 'unavailable'
    : presetList.isLoading
      ? 'loading'
      : presetList.unavailableReason
        ? 'unavailable'
        : 'ready';

  // Scope reset: a chatroom, machine, team, or workspace change clears the preset
  // presentation. Card local values are not reverted; only overrides stop applying.
  const presetScopeKey = `${chatroomId}|${machineId}|${teamRoles.join(',')}|${resolvedWorkspace?._registryId ?? ''}`;
  const [previousPresetScopeKey, setPreviousPresetScopeKey] = useState(presetScopeKey);
  if (previousPresetScopeKey !== presetScopeKey) {
    setPreviousPresetScopeKey(presetScopeKey);
    setPendingPreset(null);
    setFailedPreset(null);
    setAppliedPreset(null);
    setAppliedEntries([]);
    setPresetOverrides(new Map());
    setPresetSummary(null);
  }

  const handleSelectPreset = useCallback((preset: { presetId: string; name: string }) => {
    setFailedPreset(null);
    setPresetSummary(null);
    setPendingPreset({ presetId: preset.presetId, name: preset.name });
    setPlanNonce((nonce) => nonce + 1);
  }, []);

  const handleRetryPlan = useCallback(() => {
    if (!failedPreset) return;
    setPendingPreset(failedPreset);
    setFailedPreset(null);
    setPresetSummary(null);
    setPlanNonce((nonce) => nonce + 1);
  }, [failedPreset]);

  const handleDismissPlan = useCallback(() => {
    setPresetSummary(null);
  }, []);

  const handlePresetPlanOutcome = useCallback(
    // fallow-ignore-next-line complexity
    (outcome: SetupPresetPlanOutcome) => {
      const pending = pendingPreset;
      if (!pending) return;
      if (outcome.kind === 'error') {
        setFailedPreset(pending);
        setPendingPreset(null);
        setPresetSummary({
          tone: 'error',
          message: `Could not load preset "${pending.name}".`,
          canRetry: true,
        });
        return;
      }
      if (outcome.kind === 'unavailable') {
        setFailedPreset(pending);
        setPendingPreset(null);
        setPresetSummary({ tone: 'error', message: outcome.message, canRetry: true });
        return;
      }
      const plan = outcome.plan;
      if (!plan.preset) {
        setPendingPreset(null);
        setPresetSummary({
          tone: 'error',
          message: `Preset "${pending.name}" is no longer available.`,
          canDismiss: true,
        });
        return;
      }
      const entries: SetupPresetEntryInput[] = plan.slots
        .filter((slot: AgentModelPresetPreviewSlot) => slot.kind !== 'failed')
        .map((slot: AgentModelPresetPreviewSlot) => slot.entry);
      const ignoredRoles = plan.slots
        .filter(
          (slot: AgentModelPresetPreviewSlot) =>
            slot.kind === 'failed' && slot.reason?.code === 'role_not_in_team'
        )
        .map((slot: AgentModelPresetPreviewSlot) => slot.role);
      const unavailableRoles = plan.slots
        .filter(
          (slot: AgentModelPresetPreviewSlot) =>
            slot.kind === 'failed' && slot.reason?.code !== 'role_not_in_team'
        )
        .map((slot: AgentModelPresetPreviewSlot) => slot.role);
      const partition = partitionSetupPresetEntries({
        entries,
        ignoredRoles,
        unavailableRoles,
        rolesToShow,
        reportedHarnesses,
        modelsByHarness,
      });
      presetNonceRef.current += 1;
      const nonce = presetNonceRef.current;
      setPresetOverrides(
        new Map(
          partition.overrides.map((entry) => [
            entry.role.toLowerCase(),
            { agentHarness: entry.agentHarness, model: entry.model, nonce },
          ])
        )
      );
      setAppliedEntries(partition.overrides);
      setAppliedPreset({ presetId: pending.presetId, name: plan.preset.name });
      setPresetSummary(
        describeSetupPresetResult({
          presetName: plan.preset.name,
          partition,
          totalRoles: rolesToShow.length,
        })
      );
      setPendingPreset(null);
      setFailedPreset(null);
    },
    [pendingPreset, rolesToShow, reportedHarnesses, modelsByHarness]
  );

  const presetTriggerLabel = pendingPreset
    ? pendingPreset.name
    : presetSectionState === 'loading'
      ? 'Loading presets...'
      : presetSectionState === 'unavailable'
        ? 'Presets unavailable'
        : (appliedPreset?.name ?? 'No preset');
  const isPresetModified = appliedPreset
    ? isSetupPresetModified({ appliedEntries, roleConfigs })
    : false;

  const joinedCount = useMemo(
    () => countJoinedRoles(persistentTeamRoles, participants),
    [persistentTeamRoles, participants]
  );

  const allJoined = joinedCount === persistentTeamRoles.length && persistentTeamRoles.length > 0;

  useEffect(() => {
    if (allJoined) onAllAgentsStarted();
  }, [allJoined, onAllAgentsStarted]);

  const handleSetupConfigChange = useCallback(
    (role: string, harness: AgentHarness | null, model: string | null) => {
      if (!harness || !model) return;
      setRoleConfigs((prev) => {
        const key = role.toLowerCase();
        const existing = prev.get(key);
        if (existing?.harness === harness && existing?.model === model) {
          return prev;
        }
        const next = new Map(prev);
        next.set(key, { harness, model });
        return next;
      });
    },
    []
  );

  const handleStartAll = useCallback(async () => {
    setStartError(null);
    setStartBlock(null);
    const missing = persistentTeamRoles.filter((role) => !roleConfigs.has(role.toLowerCase()));
    if (missing.length > 0) {
      setStartBlock(
        setupStartBlockMessage({
          missingRoles: missing,
          reportedHarnesses,
          modelsByHarness,
          harnessesLoading,
          modelsLoading,
          machineName: machineNameFor(machine, machineId),
        })
      );
      return;
    }

    // Ephemeral roles start only when configured. An unconfigured ephemeral role is skipped.
    // Permanent roles are all configured at this point, so the filter keeps every one of them.
    const rolesToStart = rolesToShow.filter((role) => roleConfigs.has(role.toLowerCase()));

    setIsStartingAll(true);
    setStartError(null);
    const chatroomIdTyped = chatroomId as Id<'chatroom_rooms'>;

    const results = await startAgentsBatch(
      rolesToStart,
      (role) => {
        const config = roleConfigs.get(role.toLowerCase());
        if (!config) return null;
        return {
          machineId,
          chatroomId: chatroomIdTyped,
          role,
          model: config.model,
          agentHarness: config.harness,
          workingDir,
        };
      },
      sendCommand
    );

    setIsStartingAll(false);
    const failed = getFailedAgentRoles(results, rolesToStart);
    if (failed.length > 0) {
      setStartError(`Failed to start: ${failed.join(', ')}`);
      return;
    }
    onStartRequested?.();
  }, [
    persistentTeamRoles,
    rolesToShow,
    roleConfigs,
    sendCommand,
    machineId,
    workingDir,
    chatroomId,
    onStartRequested,
    reportedHarnesses,
    modelsByHarness,
    harnessesLoading,
    modelsLoading,
    machine,
  ]);

  const startButton = !allJoined ? (
    <button
      type="button"
      onClick={() => void handleStartAll()}
      disabled={isStartingAll || isLoadingMachines || harnessesLoading}
      className={setupPrimaryButtonClassName}
    >
      {isStartingAll ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
      Start Agents
    </button>
  ) : undefined;
  const footer =
    footerSecondary || !allJoined ? (
      <SetupStepFooter secondary={footerSecondary} primary={startButton} />
    ) : undefined;

  return (
    <SetupStepLayout autoFocusFirstControl={autoFocusFirstControl} footer={footer}>
      {bodyStart}
      <div className="flex items-start justify-between gap-4 p-4 border border-chatroom-border bg-chatroom-bg-surface">
        <div className="min-w-0 space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
            Workspace
          </p>
          <p className="text-sm font-medium text-chatroom-text-primary truncate">
            {machine ? getMachineDisplayName(machine) : machineId}
          </p>
          <p className="text-xs font-mono text-chatroom-text-secondary truncate">{workingDir}</p>
        </div>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            disabled={isStartingAll}
            className="text-[10px] font-bold uppercase tracking-widest text-chatroom-accent hover:text-chatroom-text-primary disabled:opacity-50"
          >
            Change
          </button>
        )}
      </div>

      <SetupPresetSection
        state={presetSectionState}
        presets={presetList.presets}
        triggerLabel={presetTriggerLabel}
        appliedPresetId={appliedPreset?.presetId ?? null}
        modified={isPresetModified}
        isApplyingPlan={pendingPreset !== null}
        applyingName={pendingPreset?.name ?? null}
        disabled={isStartingAll}
        unavailableReason={
          presetSectionState === 'unavailable' ? presetList.unavailableReason : null
        }
        summary={presetSummary}
        onSelectPreset={handleSelectPreset}
        onRetryPlan={handleRetryPlan}
        onDismissPlan={handleDismissPlan}
      />
      {pendingPreset && presetTarget ? (
        <SetupPresetPlanApplier
          key={planNonce}
          target={presetTarget}
          presetId={pendingPreset.presetId}
          catalogsLoaded={!harnessesLoading && !modelsLoading}
          onOutcome={handlePresetPlanOutcome}
        />
      ) : null}

      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-widest text-chatroom-text-muted">
            Agents
          </h3>
          <span className="text-xs text-chatroom-text-muted">
            {joinedCount} of {persistentTeamRoles.length} ready
          </span>
        </div>
        <AgentControlDataProvider
          value={{
            machines: lockedMachine ? [lockedMachine] : [],
            daemonConnectivity: new Map(),
            isLoadingMachines,
            agentConfigs,
            sendCommand,
          }}
        >
          <div className="border border-chatroom-border">
            {harnessesLoading ? (
              <SetupWorkspaceLoadingPanel label="Loading agent harnesses..." />
            ) : (
              rolesToShow.map((role) => {
                const participant = participants.find(
                  (p) => p.role.toLowerCase() === role.toLowerCase()
                );
                return (
                  <InlineAgentCard
                    key={role}
                    role={role}
                    // The restart stats modal selects the tab by this card's own role, so every
                    // rendered role must be listed here (matches AgentPanel's rolesToShow).
                    allRoles={rolesToShow}
                    lastSeenAt={participant?.lastSeenAt ?? null}
                    statusLabel="OFFLINE"
                    statusVariant="offline"
                    prompt=""
                    chatroomId={chatroomId}
                    teamId={teamId}
                    setupMode
                    lockedMachineId={machineId}
                    lockedWorkingDir={workingDir}
                    setupPresetOverride={presetOverrides.get(role.toLowerCase())}
                    harnessesLoading={harnessesLoading}
                    onSetupConfigChange={(harness, model) =>
                      handleSetupConfigChange(role, harness, model)
                    }
                  />
                );
              })
            )}
          </div>
        </AgentControlDataProvider>
      </div>

      {startError && <p className="text-xs text-chatroom-status-error">{startError}</p>}

      {startBlock && (
        <p
          data-testid="setup-start-block"
          data-kind={startBlock.kind}
          className="text-xs text-chatroom-status-error"
        >
          {startBlock.message}
        </p>
      )}

      {allJoined && (
        <div className="flex flex-col items-center justify-center gap-3 py-6 text-center">
          <p className="text-sm font-bold uppercase tracking-widest text-chatroom-status-success">
            All Agents Ready
          </p>
          <p className="text-xs text-chatroom-text-muted">Closing setup...</p>
        </div>
      )}
    </SetupStepLayout>
  );
});

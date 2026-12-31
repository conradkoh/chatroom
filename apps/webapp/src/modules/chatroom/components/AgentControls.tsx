'use client';
/* eslint-disable react-hooks/exhaustive-deps -- useAgentControls syncs async Convex data and team changes into local state on purpose; the refactor is tracked as tech debt. */

import { FileText } from 'lucide-react';
import {
  useState,
  useMemo,
  memo,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';

import { deriveAgentStatus, deriveRehomeLabels } from './agent-controls/derivations';
import {
  isReadyToInitialize,
  resolveInitialSelection,
  type InitializationInputs,
} from './agent-controls/initialization';
import { LoadingNotice, NoMachinesNotice, RemoteTabBody } from './agent-controls/RemoteTabParts';
import { useAgentDerivations } from './agent-controls/useAgentDerivations';
import { useAgentRunActions } from './agent-controls/useAgentRunActions';
import { useAgentSaveAction } from './agent-controls/useAgentSaveAction';
import { useModelOptions } from './agent-controls/useModelOptions';
import { useRemoteTabModel } from './agent-controls/useRemoteTabModel';
import { useSelectionHandlers } from './agent-controls/useSelectionHandlers';
import { PromptViewerModal, toTitleCase } from './AgentPanel/PromptViewerModal';
import { CopyButton } from './CopyButton';
import type { SetupPresetOverride } from './setup/setupPresetApply';
import type { MachineConnectivity } from '../../../hooks/useDaemonConnectivity';
import { useMachineConfigFavorites } from '../features/machine-config/hooks/useMachineConfigFavorites';
import { useMachineConfigUsage } from '../features/machine-config/hooks/useMachineConfigUsage';
import {
  favoriteDefaultBlocked,
  favoriteHarnessDefault,
} from '../features/machine-config/lib/favoriteDefaults';
import { buildMachineConfigScopeKey } from '../features/machine-config/lib/machineConfigScopeKey';
import type { MachineConfigEntry } from '../features/machine-config/types/machineConfig';
import { useAgentStop } from '../hooks/useAgentStop';
import type { AgentConfig, AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';
import type { Workspace } from '../types/workspace';

// ─── Types ──────────────────────────────────────────────────────────

export interface AgentControlsProps {
  role: string;
  prompt: string;
  chatroomId: string;
  connectedMachines: MachineInfo[];
  agentConfigs: AgentConfig[];
  isLoadingMachines: boolean;
  daemonStartCommand: string;
  sendCommand: SendCommandFn;
}

// ─── Hook: useAgentControls ─────────────────────────────────────────
// Encapsulates all state + logic for machine/harness/model selection and
// start/stop/restart actions. Used by both the shared tab content and
// any container that needs programmatic access.
//
// INITIALIZATION MODEL
// ────────────────────
// Form state is initialized ONCE when machines first become available.
// It uses the strongest available signal: running agent → current-team role
// config → team binding → most recently registered connected workspace.
// After initialization, all state changes come
// exclusively from explicit user interactions (handleMachineChange,
// handleHarnessChange, etc.) — never from reactive prop updates.
//
// DISPLAY WHEN RUNNING
// ─────────────────────
// When an agent is running (isAgentRunning), the display values shown in
// the form come directly from runningAgentConfig — not from internal state.
// Internal state is preserved and used when the agent stops.
//
// MODEL SELECTION
// ───────────────
// `selectedModel` is DERIVED (useMemo), not state. Per-harness user choices
// are stored in `userModelByHarness` so switching harness never loses context.
//
// The pure rules live in ./agent-controls/. This file keeps the two sync hooks, which copy async
// Convex data into local state, and composes the rest.

// ─── Sync hooks ─────────────────────────────────────────────────────

interface SelectionSyncArgs extends Omit<InitializationInputs, 'teamConfigHarness'> {
  teamId?: string;
  teamConfigHarness?: AgentHarness;
  workspaceId?: string;
  configurationLoading: boolean;
  chatroomWorkspaces?: Workspace[];
  isInitialized: boolean;
  /** The machine's harness list is still loading, so initialization must wait for it. */
  harnessesLoading: boolean;
  previousTeamIdRef: RefObject<string | undefined>;
  initialTeamConfigHarnessRef: RefObject<AgentHarness | undefined>;
  harnessTouchedRef: RefObject<boolean>;
  favoriteDefaultAppliedForRef: RefObject<string | null>;
  setSelectedMachineId: Dispatch<SetStateAction<string | null>>;
  setSelectedHarness: Dispatch<SetStateAction<AgentHarness | null>>;
  setUserModelByHarness: Dispatch<SetStateAction<Partial<Record<AgentHarness, string>>>>;
  setWorkingDir: Dispatch<SetStateAction<string>>;
  setIsInitialized: Dispatch<SetStateAction<boolean>>;
}

/**
 * Resets the selection when the team changes, and initializes it once from the persisted state.
 * Both effects copy async data into local state on purpose (see the file-level directive).
 */
function useSelectionInitialization(args: SelectionSyncArgs): void {
  const {
    teamId,
    teamConfigHarness,
    workspaceId,
    configurationLoading,
    isInitialized,
    harnessesLoading,
    connectedMachines,
    roleConfigs,
    runningAgentConfig,
    teamConfigMachineId,
    chatroomWorkspaces,
    chatroomWorkspacesLoading,
    initializationWorkspaces,
    preferredWorkspace,
    lockedMachineId,
    lockedWorkingDir,
    defaultHarnessAllowed,
    previousTeamIdRef,
    initialTeamConfigHarnessRef,
    harnessTouchedRef,
    favoriteDefaultAppliedForRef,
    setSelectedMachineId,
    setSelectedHarness,
    setUserModelByHarness,
    setWorkingDir,
    setIsInitialized,
  } = args;

  useEffect(() => {
    if (previousTeamIdRef.current === teamId) return;
    previousTeamIdRef.current = teamId;
    initialTeamConfigHarnessRef.current = teamConfigHarness;
    setSelectedMachineId(null);
    setSelectedHarness(null);
    setUserModelByHarness({});
    setWorkingDir('');
    setIsInitialized(false);
    harnessTouchedRef.current = false;
    favoriteDefaultAppliedForRef.current = null;
  }, [teamId, teamConfigHarness]);

  // Update the ref if it's still unset and teamConfigHarness arrives before initialization.
  // Safe to do in render: runs only before initialization, is a one-way undefined→defined
  // transition, and setting a ref does not trigger re-renders.
  if (
    !isInitialized &&
    initialTeamConfigHarnessRef.current === undefined &&
    teamConfigHarness !== undefined
  ) {
    initialTeamConfigHarnessRef.current = teamConfigHarness;
  }

  // Fires exactly once — when machines first become available and their harness list has loaded.
  // The "last used" config is derived solely from the persisted launch snapshot (roleConfigs).
  useEffect(() => {
    if (
      !isReadyToInitialize({
        isInitialized,
        connectedCount: connectedMachines.length,
        workspaceId,
        configurationLoading,
        harnessesLoading,
      })
    )
      return;
    const init = resolveInitialSelection({
      connectedMachines,
      roleConfigs,
      runningAgentConfig,
      teamConfigMachineId,
      teamConfigHarness: initialTeamConfigHarnessRef.current,
      initializationWorkspaces,
      preferredWorkspace,
      chatroomWorkspacesLoading,
      lockedMachineId,
      lockedWorkingDir,
      defaultHarnessAllowed,
    });
    if (!init) return;
    // The persisted snapshot or team config already chose this machine's harness, so the
    // favourite default must not run for it.
    if (init.seededFromConfig) favoriteDefaultAppliedForRef.current = init.machineId;
    setSelectedMachineId(init.machineId);
    // An explicit harness pick made before initialization is the user's choice and must not be
    // replaced by the derived one.
    if (!harnessTouchedRef.current) setSelectedHarness(init.harness);
    setWorkingDir(init.workingDir);
    setIsInitialized(true);
  }, [
    isInitialized,
    harnessesLoading,
    connectedMachines,
    roleConfigs,
    runningAgentConfig,
    chatroomWorkspaces,
    initializationWorkspaces,
    chatroomWorkspacesLoading,
    configurationLoading,
    workspaceId,
    lockedMachineId,
    lockedWorkingDir,
    defaultHarnessAllowed,
    teamConfigMachineId,
    preferredWorkspace,
  ]);
}

interface FavoriteDefaultArgs {
  isInitialized: boolean;
  selectedMachineId: string | null;
  chatroomId: string;
  teamId?: string;
  role: string;
  roleConfigs: AgentConfig[];
  runningAgentConfig: AgentConfig | undefined;
  availableHarnessesForMachine: AgentHarness[];
  /** The machine's harness list is still loading. The one-shot default must wait for it. */
  harnessesLoading: boolean;
  harnessTouchedRef: RefObject<boolean>;
  favoriteDefaultAppliedForRef: RefObject<string | null>;
  setSelectedHarness: Dispatch<SetStateAction<AgentHarness | null>>;
}

/**
 * Favourite-based default harness. Runs once per machine, after initialization. The machine's
 * favourites (same scope as RemoteTabContent, so the query is shared) pick the top usable harness.
 * Persisted snapshots, running agents, seeded team config and explicit user choices always win.
 * Returns the favourites so the model options can use them.
 *
 * CONSTRAINT: the one-shot ref is consumed only once the harness list is loaded. Consuming it
 * against an empty list would drop the default for good, because the list fills in later.
 */
function useFavoriteHarnessDefault(args: FavoriteDefaultArgs): readonly MachineConfigEntry[] {
  const {
    isInitialized,
    selectedMachineId,
    chatroomId,
    teamId,
    role,
    roleConfigs,
    runningAgentConfig,
    availableHarnessesForMachine,
    harnessesLoading,
    harnessTouchedRef,
    favoriteDefaultAppliedForRef,
    setSelectedHarness,
  } = args;

  const defaultsFavoriteScope = useMemo(
    () =>
      selectedMachineId && teamId
        ? { machineId: selectedMachineId, chatroomId, teamId, role }
        : undefined,
    [selectedMachineId, chatroomId, teamId, role]
  );
  const { favorites: defaultFavorites, isLoading: defaultFavoritesLoading } =
    useMachineConfigFavorites(defaultsFavoriteScope);

  // Ready once the machine is initialized, its harness list and its favourites have loaded. Until
  // then the default is not decided, so a late load can still apply it.
  const favoriteDefaultReady =
    isInitialized &&
    !!selectedMachineId &&
    !!defaultsFavoriteScope &&
    !defaultFavoritesLoading &&
    !harnessesLoading;

  useEffect(() => {
    if (!favoriteDefaultReady || favoriteDefaultAppliedForRef.current === selectedMachineId) return;
    favoriteDefaultAppliedForRef.current = selectedMachineId;
    const hasSnapshot = roleConfigs.some((c) => c.machineId === selectedMachineId);
    const harness = favoriteHarnessDefault({
      favorites: defaultFavorites,
      availableHarnesses: availableHarnessesForMachine,
      blocked: favoriteDefaultBlocked(harnessTouchedRef.current, runningAgentConfig, hasSnapshot),
    });
    if (harness) setSelectedHarness(harness);
  }, [
    favoriteDefaultReady,
    selectedMachineId,
    defaultFavorites,
    availableHarnessesForMachine,
    roleConfigs,
    runningAgentConfig,
  ]);

  return defaultFavorites;
}

// ─── Composition ────────────────────────────────────────────────────

export function useAgentControls({
  role,
  chatroomId,
  workspaceId,
  connectedMachines,
  agentConfigs,
  sendCommand,
  teamConfigModel,
  teamConfigHarness,
  teamConfigMachineId,
  configurationLoading = false,
  chatroomWorkspaces,
  chatroomWorkspacesLoading,
  runtimeIsRunning = false,
  lockedMachineId,
  lockedWorkingDir,
  defaultHarnessAllowed = true,
  teamId,
  harnessesLoading = false,
  setupPresetOverride,
}: {
  role: string;
  chatroomId: string;
  workspaceId?: string;
  connectedMachines: MachineInfo[];
  agentConfigs: AgentConfig[];
  sendCommand: AgentControlsProps['sendCommand'];
  /** Model from team config — used as fallback when machine config has no model */
  teamConfigModel?: string;
  /** Harness from team config — used as a seeding hint for initialization when
   *  no roleConfig is found */
  teamConfigHarness?: AgentHarness;
  /** Team-config machine binding for this role (from team agent config / agent status view). */
  teamConfigMachineId?: string | null;
  /** The selected workspace's last configuration is still loading. */
  configurationLoading?: boolean;
  /** The machine's harness list (capabilities) is still loading. Initialization and the favourite
   *  default wait for it, so they never run against an empty list. */
  harnessesLoading?: boolean;
  /** Team ID for role/team-specific defaults. */
  teamId?: string;
  /** Registered workspaces for this chatroom — used to auto-detect working dir when empty */
  chatroomWorkspaces?: Workspace[];
  /** When true, init defers until workspaces load if working dir may come from the registry */
  chatroomWorkspacesLoading?: boolean;
  /** Running state from the daemon-fed status projection. */
  runtimeIsRunning?: boolean;
  /** Setup wizard: lock machine and working directory. */
  lockedMachineId?: string;
  lockedWorkingDir?: string;
  /**
   * False for an opt-in role: the surface must not fill its harness from the default, so only a
   * saved snapshot, the team config, a favourite or the user can choose one. Defaults to true.
   */
  defaultHarnessAllowed?: boolean;
  /** Setup mode only: preset-picked harness and model for this card. Applied once per nonce. */
  setupPresetOverride?: SetupPresetOverride;
}) {
  const { requestAgentStop } = useAgentStop();
  // Snapshot teamConfigHarness at mount — used as a seeding hint during initialization only
  const initialTeamConfigHarnessRef = useRef(teamConfigHarness);
  const previousTeamIdRef = useRef(teamId);
  // Favourite-based default (one-shot per machine). harnessTouchedRef blocks it after any explicit
  // harness or model choice. favoriteDefaultAppliedForRef records the machine it was decided for.
  const harnessTouchedRef = useRef(false);
  const favoriteDefaultAppliedForRef = useRef<string | null>(null);

  const [selectedMachineId, setSelectedMachineId] = useState<string | null>(null);
  const [selectedHarness, setSelectedHarness] = useState<AgentHarness | null>(null);
  // Per-harness user model choice. Keyed by AgentHarness string.
  const [userModelByHarness, setUserModelByHarness] = useState<
    Partial<Record<AgentHarness, string>>
  >({});
  const [workingDir, setWorkingDir] = useState<string>('');
  const [isStarting, setIsStarting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isStopSubmitting, setIsStopSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [rehomeConfirmOpen, setRehomeConfirmOpen] = useState(false);
  // Guards initialization — fires exactly once when machines become available
  const [isInitialized, setIsInitialized] = useState(false);

  const {
    roleConfigs,
    preferredWorkspace,
    initializationWorkspaces,
    runningAgentConfig,
    displayAgentConfig,
    availableHarnessesForMachine,
    harnessVersionsForMachine,
  } = useAgentDerivations({
    role,
    agentConfigs,
    workspaceId,
    chatroomWorkspaces,
    connectedMachines,
    runtimeIsRunning,
    selectedMachineId,
  });

  useSelectionInitialization({
    teamId,
    teamConfigHarness,
    workspaceId,
    configurationLoading,
    harnessesLoading,
    connectedMachines,
    roleConfigs,
    runningAgentConfig,
    teamConfigMachineId,
    chatroomWorkspaces,
    chatroomWorkspacesLoading,
    initializationWorkspaces,
    preferredWorkspace,
    lockedMachineId,
    lockedWorkingDir,
    defaultHarnessAllowed,
    isInitialized,
    previousTeamIdRef,
    initialTeamConfigHarnessRef,
    harnessTouchedRef,
    favoriteDefaultAppliedForRef,
    setSelectedMachineId,
    setSelectedHarness,
    setUserModelByHarness,
    setWorkingDir,
    setIsInitialized,
  });

  const defaultFavorites = useFavoriteHarnessDefault({
    isInitialized,
    selectedMachineId,
    chatroomId,
    teamId,
    role,
    roleConfigs,
    runningAgentConfig,
    availableHarnessesForMachine,
    harnessesLoading,
    harnessTouchedRef,
    favoriteDefaultAppliedForRef,
    setSelectedHarness,
  });

  // While an agent runs, its config drives the displayed machine and harness. Derive model
  // options from the same values so the catalog query and the displayed model always agree.
  const displayMachineId = displayAgentConfig?.machineId ?? selectedMachineId;
  const displayHarness = displayAgentConfig?.agentType ?? selectedHarness;

  const {
    availableModelsForHarness,
    visibleModels,
    machineModelFilter,
    selectedModel,
    machineModelsLoading,
  } = useModelOptions({
    machineId: displayMachineId,
    harness: displayHarness,
    roleConfigs,
    teamConfigModel,
    userModelByHarness,
    defaultFavorites,
  });

  const isAgentRunning = !!displayAgentConfig;
  const hasModels = availableModelsForHarness.length > 0;
  const status = deriveAgentStatus({
    selectedMachineId,
    selectedHarness,
    selectedModel,
    hasModels,
    workingDir,
    workspaceId,
    isStarting,
    isSaving,
    isStopSubmitting,
    isAgentRunning,
    success,
  });

  const rehomeDialogLabels = useMemo(
    () => deriveRehomeLabels(teamConfigMachineId, selectedMachineId, connectedMachines),
    [teamConfigMachineId, selectedMachineId, connectedMachines]
  );

  const machineConfigScopeKeyForControls = useMemo(
    () =>
      selectedMachineId && teamId
        ? buildMachineConfigScopeKey(selectedMachineId, teamId, role)
        : undefined,
    [selectedMachineId, teamId, role]
  );
  const { recordUsage: recordMachineConfigUsage } = useMachineConfigUsage(
    machineConfigScopeKeyForControls
  );

  const runActions = useAgentRunActions({
    chatroomId,
    workspaceId,
    role,
    selectedMachineId,
    selectedHarness,
    selectedModel,
    workingDir,
    displayAgentConfig,
    teamConfigMachineId,
    sendCommand,
    requestAgentStop,
    recordMachineConfigUsage,
    setIsStarting,
    setError,
    setSuccess,
    setIsStopSubmitting,
    setRehomeConfirmOpen,
  });

  const handleSaveConfig = useAgentSaveAction({
    chatroomId,
    workspaceId,
    role,
    selectedMachineId,
    selectedHarness,
    selectedModel,
    workingDir,
    canSave: status.canSave,
    setIsSaving,
    setError,
    setSuccess,
  });

  const selectionHandlers = useSelectionHandlers({
    lockedMachineId,
    lockedWorkingDir,
    roleConfigs,
    chatroomWorkspaces,
    selectedHarness,
    harnessTouchedRef,
    favoriteDefaultAppliedForRef,
    setSelectedMachineId,
    setSelectedHarness,
    setUserModelByHarness,
    setWorkingDir,
  });

  // Setup preset override: apply once per nonce so a manual edit after the pick wins, and a
  // fresh pick (new nonce) reapplies over manual edits. Marking the harness touched stops the
  // favourite default and late initialization from replacing the preset pick.
  const lastPresetNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!setupPresetOverride) return;
    if (lastPresetNonceRef.current === setupPresetOverride.nonce) return;
    lastPresetNonceRef.current = setupPresetOverride.nonce;
    harnessTouchedRef.current = true;
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-derived-state -- intentional: a setup preset pick is an external event that must write the card selection once per nonce
    setSelectedHarness(setupPresetOverride.agentHarness);
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-derived-state -- intentional: a setup preset pick is an external event that must write the card selection once per nonce
    setUserModelByHarness((prev) => ({
      ...prev,
      [setupPresetOverride.agentHarness]: setupPresetOverride.model,
    }));
  }, [setupPresetOverride]);

  return {
    workspaceId,
    selectedMachineId,
    selectedHarness,
    selectedModel,
    isInitialized,
    workingDir,
    isStarting,
    isSaving,
    isStopping: status.isStopping,
    stopFailed: false,
    error,
    success,
    roleConfigs,
    runningAgentConfig,
    displayAgentConfig,
    availableHarnessesForMachine,
    harnessVersionsForMachine,
    /** The machine harness list is still resolving. */
    harnessListLoading: harnessesLoading,
    /** The machine's model catalog is still resolving. */
    modelsLoading: machineModelsLoading,
    availableModelsForHarness,
    visibleModels,
    machineModelFilter,
    isAgentRunning,
    isBusy: status.isBusy,
    hasModels,
    canStart: status.canStart,
    canSave: status.canSave,
    canStop: status.canStop,
    canRestart: status.canRestart,
    handleStartAgent: runActions.handleStartAgent,
    handleSaveConfig,
    handleStopAgent: runActions.handleStopAgent,
    handleRestartAgent: runActions.handleRestartAgent,
    handleMachineChange: selectionHandlers.handleMachineChange,
    handleHarnessChange: selectionHandlers.handleHarnessChange,
    handleModelChange: selectionHandlers.handleModelChange,
    handleWorkingDirChange: selectionHandlers.handleWorkingDirChange,
    rehomeConfirmOpen,
    rehomeDialogLabels,
    handleConfirmRehomeStart: runActions.handleConfirmRehomeStart,
    handleCancelRehomeStart: runActions.handleCancelRehomeStart,
    teamId,
  };
}

// ─── Component: RemoteTabContent ────────────────────────────────────
// The "Remote" tab UI: machine selection, harness, model, working dir,
// start/stop/restart buttons. The state lives in useRemoteTabModel and the rows in
// ./agent-controls/RemoteTabParts.

interface RemoteTabContentProps {
  controls: ReturnType<typeof useAgentControls>;
  connectedMachines: MachineInfo[];
  daemonConnectivity?: Map<string, MachineConnectivity>;
  isLoadingMachines: boolean;
  daemonStartCommand: string;
  chatroomId: string;
  role: string;
  /** When provided, skips a duplicate workspace registry subscription in this tab. */
  linkedMachineIds?: ReadonlySet<string>;
  setupMode?: boolean;
}

export const RemoteTabContent = memo(function RemoteTabContent({
  controls,
  connectedMachines,
  daemonConnectivity,
  isLoadingMachines,
  daemonStartCommand,
  chatroomId,
  role,
  linkedMachineIds,
  setupMode = false,
}: RemoteTabContentProps) {
  const model = useRemoteTabModel({
    controls,
    connectedMachines,
    isLoadingMachines,
    chatroomId,
    role,
    linkedMachineIdsProp: linkedMachineIds,
  });

  return (
    <div className="space-y-2">
      {isLoadingMachines ? (
        <LoadingNotice />
      ) : model.hasNoMachines ? (
        <NoMachinesNotice daemonStartCommand={daemonStartCommand} />
      ) : (
        <RemoteTabBody
          controls={controls}
          model={model}
          connectedMachines={connectedMachines}
          isLoadingMachines={isLoadingMachines}
          setupMode={setupMode}
          daemonConnectivity={daemonConnectivity}
          chatroomId={chatroomId}
          role={role}
        />
      )}
    </div>
  );
});

// ─── Component: CustomTabContent ────────────────────────────────────
// The "Custom" tab UI: prompt preview with copy button.

interface CustomTabContentProps {
  role: string;
  prompt: string;
}

export const CustomTabContent = memo(function CustomTabContent({
  role,
  prompt,
}: CustomTabContentProps) {
  const [viewerOpen, setViewerOpen] = useState(false);

  return (
    <>
      {/* Single prompt row — uses div instead of button to avoid nesting CopyButton's <button> inside a <button> */}
      <div
        role="button"
        tabIndex={0}
        className="w-full flex items-center gap-2 text-left hover:bg-chatroom-bg-hover transition-colors px-2 py-2 -mx-2 cursor-pointer"
        onClick={() => setViewerOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setViewerOpen(true);
          }
        }}
      >
        <FileText size={14} className="text-chatroom-text-muted flex-shrink-0" />
        <span className="flex-1 text-[12px] font-medium text-chatroom-text-secondary">
          {toTitleCase(role)} Prompt
        </span>
        <div onClick={(e) => e.stopPropagation()}>
          <CopyButton text={prompt} label="Copy" copiedLabel="Copied!" variant="compact" />
        </div>
      </div>

      {/* Prompt viewer modal */}
      <PromptViewerModal
        open={viewerOpen}
        onClose={() => setViewerOpen(false)}
        role={role}
        prompt={prompt}
      />
    </>
  );
});

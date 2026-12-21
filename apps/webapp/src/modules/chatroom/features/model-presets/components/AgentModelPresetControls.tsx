'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useMemo, useRef, useState } from 'react';

import { AgentModelPresetPicker } from './AgentModelPresetPicker';
import { DeletePresetDialog } from './DeletePresetDialog';
import { PresetApplyDialog } from './PresetApplyDialog';
import { PresetApplySummary } from './PresetApplySummary';
import { SavePresetDialog } from './SavePresetDialog';
import { SidebarSection } from '../../../components/sidebar/SidebarSection';
import { useChatroomWorkspace } from '../../../context/ChatroomWorkspaceContext';
import { ApplyToMachineDialog } from '../../apply-to-machine/components/ApplyToMachineDialog';
import { ApplyToMachinePicker } from '../../apply-to-machine/components/ApplyToMachinePicker';
import { ApplyToMachineSummary } from '../../apply-to-machine/components/ApplyToMachineSummary';
import { useApplyToMachine } from '../../apply-to-machine/hooks/useApplyToMachine';
import type { ApplyToMachineResult } from '../../apply-to-machine/types/applyToMachine';
import { useAgentModelPresets } from '../hooks/useAgentModelPresets';
import type { PresetApplySummaryModel } from '../lib/presetCopy';
import type { AgentModelPresetSummary } from '../types/modelPresets';

import { InlineFeedback } from '@/components/inline-feedback';

export interface AgentModelPresetControlsProps {
  /** True while the guarded team switch checks or commits. Disables the preset controls. */
  disabled?: boolean;
}

const SAVE_DISABLED_REASON = 'No agent on this workspace has a saved harness and model.';

type SaveDialogState = { initialName: string; from: 'trigger' | 'shortcut' } | null;

/**
 * The preset row composite.
 *
 * Owns row 2, the save shortcut, the disabled-reason line, the inline summary
 * and all four dialogs. It is the only preset component `AgentPanel` imports.
 */
// fallow-ignore-next-line complexity
export function AgentModelPresetControls({ disabled = false }: AgentModelPresetControlsProps) {
  const { chatroomId, activeWorkspace } = useChatroomWorkspace();
  // The context keeps the registry id as a plain string; the Convex workspace id
  // is that same value, so this is the boundary where it gains the brand.
  const workspaceId = (activeWorkspace?._registryId ?? null) as Id<'chatroom_workspaces'> | null;
  const target = useMemo(
    () => (workspaceId ? { chatroomId, workspaceId } : null),
    [chatroomId, workspaceId]
  );
  const presets = useAgentModelPresets(target);
  const applyToMachine = useApplyToMachine(target);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const applyTriggerRef = useRef<HTMLButtonElement>(null);
  const saveShortcutRef = useRef<HTMLButtonElement>(null);
  const [saveDialog, setSaveDialog] = useState<SaveDialogState>(null);
  const [deletePreset, setDeletePreset] = useState<AgentModelPresetSummary | null>(null);
  const [applyPreset, setApplyPreset] = useState<AgentModelPresetSummary | null>(null);
  const [summary, setSummary] = useState<PresetApplySummaryModel | null>(null);
  const [applyDialogOpen, setApplyDialogOpen] = useState(false);
  const [applySummary, setApplySummary] = useState<Extract<
    ApplyToMachineResult,
    { outcome: 'complete' }
  > | null>(null);

  // A scope change clears the last outcome, as the panel does for its own session state.
  // The assignment token's revision is part of the key: a re-assignment with the same
  // team kind still changes the room's team and must clear the summary. The workspace is
  // part of the key because an apply changes only that workspace's agents.
  const activeTeam = presets.activeTeam;
  const scopeKey = `${chatroomId}|${workspaceId ?? 'no-workspace'}|${
    activeTeam ? `${activeTeam.teamStructureId}:${activeTeam.updatedAt}` : 'none'
  }`;
  const [summaryScopeKey, setSummaryScopeKey] = useState(scopeKey);
  if (summaryScopeKey !== scopeKey) {
    setSummaryScopeKey(scopeKey);
    setSummary(null);
  }
  // The same scope key clears both summaries.
  const [applySummaryScopeKey, setApplySummaryScopeKey] = useState(scopeKey);
  if (applySummaryScopeKey !== scopeKey) {
    setApplySummaryScopeKey(scopeKey);
    setApplySummary(null);
  }

  const unavailableReason = presets.unavailableReason;
  const canSave = presets.hasSavedConfiguration && unavailableReason === null;

  return (
    <>
      <SidebarSection.Toolbar className="border-chatroom-border pt-0 pb-2 flex-wrap gap-2">
        <div className="flex min-w-[8rem] flex-1 items-center gap-1">
          <div className="min-w-0 flex-1">
            <AgentModelPresetPicker
              triggerRef={triggerRef}
              presets={presets.presets}
              activePreset={presets.activePreset}
              isLoading={presets.isLoading}
              unavailableReason={unavailableReason}
              canSave={canSave}
              saveDisabledReason={SAVE_DISABLED_REASON}
              disabled={disabled}
              onSaveNew={() => setSaveDialog({ initialName: '', from: 'trigger' })}
              onSelect={setApplyPreset}
              onRequestDelete={setDeletePreset}
            />
          </div>
          <ApplyToMachinePicker
            plan={applyToMachine.plan}
            isLoading={applyToMachine.isLoading}
            unavailableReason={applyToMachine.unavailableReason}
            disabled={disabled}
            triggerRef={applyTriggerRef}
            onOpenDialog={() => setApplyDialogOpen(true)}
          />
        </div>
        {presets.activePreset?.modified ? (
          <button
            ref={saveShortcutRef}
            type="button"
            onClick={() =>
              setSaveDialog({ initialName: presets.activePreset?.name ?? '', from: 'shortcut' })
            }
            disabled={!canSave || disabled}
            title={
              disabled
                ? 'Wait for the team switch to finish'
                : canSave
                  ? 'Save the current configuration to this preset'
                  : SAVE_DISABLED_REASON
            }
            data-testid="preset-save-changes"
            className="h-[29px] shrink-0 border border-chatroom-status-warning/40 bg-chatroom-status-warning/10 px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-status-warning transition-colors enabled:hover:bg-chatroom-status-warning/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save changes
          </button>
        ) : null}
      </SidebarSection.Toolbar>

      {unavailableReason ? (
        <InlineFeedback
          variant="text"
          feedback={{ id: 0, tone: 'error', message: unavailableReason }}
          data-testid="preset-unavailable"
          className="mx-3 mb-2 text-[10px] leading-4"
        />
      ) : null}

      {applyToMachine.unavailableReason ? (
        <InlineFeedback
          variant="text"
          data-testid="apply-to-machine-unavailable"
          feedback={{ id: 0, tone: 'error', message: applyToMachine.unavailableReason }}
          className="mx-3 mb-2 text-[10px] leading-4"
        />
      ) : null}

      {summary ? <PresetApplySummary summary={summary} onDismiss={() => setSummary(null)} /> : null}

      {applySummary ? (
        <ApplyToMachineSummary result={applySummary} onDismiss={() => setApplySummary(null)} />
      ) : null}

      <SavePresetDialog
        open={saveDialog !== null}
        initialName={saveDialog?.initialName ?? ''}
        limits={presets.limits}
        presets={presets.presets}
        finalFocusRef={saveDialog?.from === 'shortcut' ? saveShortcutRef : triggerRef}
        onClose={() => setSaveDialog(null)}
        onSubmit={presets.write}
      />

      <DeletePresetDialog
        preset={deletePreset}
        onClose={() => setDeletePreset(null)}
        onDelete={presets.remove}
        finalFocusRef={triggerRef}
      />

      <PresetApplyDialog
        preset={applyPreset}
        target={target}
        onClose={() => setApplyPreset(null)}
        onApplied={(name, slots) => setSummary({ name, slots })}
        finalFocusRef={triggerRef}
      />

      <ApplyToMachineDialog
        open={applyDialogOpen}
        plan={applyToMachine.plan}
        isLoading={applyToMachine.isLoading}
        unavailableReason={applyToMachine.unavailableReason}
        isApplying={applyToMachine.isApplying}
        finalFocusRef={applyTriggerRef}
        onClose={() => setApplyDialogOpen(false)}
        onApplyStart={() => setApplySummary(null)}
        onApplied={(result) => setApplySummary(result)}
        onReviewAgain={applyToMachine.reviewAgain}
        apply={applyToMachine.apply}
      />
    </>
  );
}

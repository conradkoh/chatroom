'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import { useMemo, useRef, useState } from 'react';

import { AgentModelPresetPicker } from './AgentModelPresetPicker';
import { DeletePresetDialog } from './DeletePresetDialog';
import { PresetApplyDialog } from './PresetApplyDialog';
import { PresetApplySummary } from './PresetApplySummary';
import { PresetEditorDialog } from './PresetEditorDialog';
import { SidebarSection } from '../../../components/sidebar/SidebarSection';
import { useChatroomWorkspace } from '../../../context/ChatroomWorkspaceContext';
import { getWorkspaceDisplayHostname } from '../../../types/workspace';
import { ApplyToMachineDialog } from '../../apply-to-machine/components/ApplyToMachineDialog';
import { ApplyToMachinePicker } from '../../apply-to-machine/components/ApplyToMachinePicker';
import { ApplyToMachineRunPanel } from '../../apply-to-machine/components/ApplyToMachineRunPanel';
import { useApplyToMachine } from '../../apply-to-machine/hooks/useApplyToMachine';
import { useAgentModelPresets } from '../hooks/useAgentModelPresets';
import { usePresetEditorSeeds } from '../hooks/usePresetEditorSeeds';
import type { PresetApplySummaryModel } from '../lib/presetCopy';
import type { AgentModelPresetSummary, PresetEditorEntry } from '../types/modelPresets';

import { InlineFeedback } from '@/components/inline-feedback';

export interface AgentModelPresetControlsProps {
  /** True while the guarded team switch checks or commits. Disables the preset controls. */
  disabled?: boolean;
}

const SAVE_DISABLED_REASON = 'No agent on this workspace has a saved harness and model.';

type PresetEditorState =
  | { kind: 'create' }
  | { kind: 'edit'; preset: AgentModelPresetSummary; seedFromCurrent: boolean }
  | null;

/**
 * The preset row composite.
 *
 * Owns row 2, the deviation apply action, the disabled-reason line, the inline
 * summary and all four dialogs. It is the only preset component `AgentPanel` imports.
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
  const [editor, setEditor] = useState<PresetEditorState>(null);
  const editorSeeds = usePresetEditorSeeds({
    target,
    mode: editor?.kind ?? null,
    presetId: editor?.kind === 'edit' ? editor.preset.presetId : null,
    // Update-from-current seeds from the live configuration; the pencil edits
    // the stored preset.
    seedFromCurrent: editor?.kind === 'edit' ? editor.seedFromCurrent : false,
  });
  const applyToMachine = useApplyToMachine(target);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const applyTriggerRef = useRef<HTMLButtonElement>(null);
  const applyActiveRef = useRef<HTMLButtonElement>(null);
  const [deletePreset, setDeletePreset] = useState<AgentModelPresetSummary | null>(null);
  const [applyPreset, setApplyPreset] = useState<AgentModelPresetSummary | null>(null);
  // The apply dialog focus source. It outlives the dialog state because the
  // closing render still reads it, so it resets on open and on success,
  // never on close.
  const [applyFromDeviation, setApplyFromDeviation] = useState(false);
  const [summary, setSummary] = useState<PresetApplySummaryModel | null>(null);
  const [applyDialogOpen, setApplyDialogOpen] = useState(false);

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

  const unavailableReason = presets.unavailableReason;
  const canSave = presets.hasSavedConfiguration && unavailableReason === null;
  const sourceTeamName = presets.activeTeam
    ? getTeamStructure({ teamId: presets.activeTeam.teamStructureId }).teamName
    : '';
  const workspaceLabel = activeWorkspace
    ? `${getWorkspaceDisplayHostname(activeWorkspace)}:${activeWorkspace.workingDir}`
    : '';
  const activePreset = presets.activePreset;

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
              onSaveNew={() => setEditor({ kind: 'create' })}
              onEdit={(preset) => setEditor({ kind: 'edit', preset, seedFromCurrent: false })}
              onUpdateFromCurrent={(preset) =>
                setEditor({ kind: 'edit', preset, seedFromCurrent: true })
              }
              onSelect={(preset) => {
                setApplyFromDeviation(false);
                setApplyPreset(preset);
              }}
              onRequestDelete={setDeletePreset}
            />
          </div>
          <ApplyToMachinePicker
            disabled={disabled || workspaceId === null || presets.activeTeam === null}
            triggerRef={applyTriggerRef}
            onOpenDialog={() => setApplyDialogOpen(true)}
          />
        </div>
        {activePreset?.modified ? (
          <button
            ref={applyActiveRef}
            type="button"
            onClick={() => {
              setApplyFromDeviation(true);
              setApplyPreset(activePreset);
            }}
            disabled={disabled}
            title={
              disabled
                ? 'Wait for the team switch to finish'
                : 'Apply the active preset to this chatroom'
            }
            data-testid="preset-apply-active"
            className="h-[29px] shrink-0 border border-chatroom-accent bg-chatroom-accent px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-on-accent transition-opacity enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Apply preset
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

      {applyToMachine.run ? (
        <ApplyToMachineRunPanel
          run={applyToMachine.run}
          cancelRun={applyToMachine.cancelRun}
          dismissRun={applyToMachine.dismissRun}
          returnFocusRef={applyTriggerRef}
        />
      ) : null}

      {summary ? <PresetApplySummary summary={summary} onDismiss={() => setSummary(null)} /> : null}

      <PresetEditorDialog
        open={editor !== null}
        mode={editor?.kind === 'edit' ? 'edit' : 'create'}
        seeds={editorSeeds.seeds}
        loadError={editorSeeds.loadError}
        machineId={editorSeeds.machineId}
        harnesses={editorSeeds.harnesses}
        modelsByHarness={editorSeeds.modelsByHarness}
        modelsLoading={editorSeeds.modelsLoading}
        limits={presets.limits}
        presets={presets.presets}
        editingPresetId={editor?.kind === 'edit' ? editor.preset.presetId : null}
        finalFocusRef={triggerRef}
        onClose={() => setEditor(null)}
        onSubmit={(name, entries: readonly PresetEditorEntry[]) => {
          if (editor?.kind === 'edit') {
            // An edit must carry its pinned revision. Without it the write
            // would silently fall back to a create/replace and skip the
            // stale-preset check, so fail closed instead. The dialog shows
            // this as its generic save error and stays open.
            if (!editorSeeds.preset) {
              throw new Error('This preset is no longer available.');
            }
            return presets.write(name, entries, {
              presetId: editorSeeds.preset.presetId,
              expectedUpdatedAt: editorSeeds.preset.updatedAt,
            });
          }
          return presets.write(name, entries);
        }}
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
        onApplied={(name, slots) => {
          setSummary({ name, slots });
          // A successful deviation apply clears `modified`, so the deviation
          // button unmounts. Return focus to the picker trigger instead.
          setApplyFromDeviation(false);
        }}
        finalFocusRef={applyFromDeviation && activePreset?.modified ? applyActiveRef : triggerRef}
      />

      <ApplyToMachineDialog
        open={applyDialogOpen}
        sourceTeamName={sourceTeamName}
        workspaceLabel={workspaceLabel}
        hasSavedSettings={presets.hasSavedConfiguration}
        finalFocusRef={applyTriggerRef}
        onClose={() => setApplyDialogOpen(false)}
        onStarted={() => setApplyDialogOpen(false)}
        start={applyToMachine.start}
      />
    </>
  );
}

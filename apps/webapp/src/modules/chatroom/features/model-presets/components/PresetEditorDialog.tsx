'use client';

import { sortAgentRolesByClass } from '@workspace/shared/domain/agent-role';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { ModelPickerField } from '../../../components/model-selection/ModelPickerField';
import { HarnessHarnessSelect } from '../../../direct-harness/components/harness-selectors/HarnessHarnessSelect';
import type { HarnessOption } from '../../../direct-harness/hooks/useHarnessConfig';
import { findPresetByName, validatePresetName } from '../lib/presetCopy';
import type {
  AgentModelPresetLimitValues,
  AgentModelPresetSummary,
  PresetEditorEntry,
  PresetEditorSeedRow,
  WriteAgentModelPresetResult,
} from '../types/modelPresets';

import { Button } from '@/components/ui/button';
import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { chatroomIndustrialButtonPrimaryClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface PresetEditorDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  seeds: readonly PresetEditorSeedRow[] | undefined;
  loadError: string | null;
  machineId: string | null;
  harnesses: readonly HarnessOption[];
  modelsByHarness: Readonly<Record<string, readonly string[]>>;
  modelsLoading: boolean;
  limits: AgentModelPresetLimitValues;
  presets: readonly AgentModelPresetSummary[];
  editingPresetId: string | null;
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSubmit: (
    name: string,
    entries: readonly PresetEditorEntry[]
  ) => Promise<WriteAgentModelPresetResult>;
}

// Editable rows use the seed-row shape directly. Row edits always copy
// (`{ ...row, ... }`), so sharing the seed objects is safe.

/**
 * Splits rows into the team sidebar's sections: permanent rows keep seed
 * (authored team) order, then ephemeral rows follow `sortAgentRolesByClass`,
 * mirroring `getWorkspaceAgentRoles`. A seed row's `optional` flag marks an
 * ephemeral lifecycle role: `getTeamStructure` sets `optional` exactly when
 * the lifecycle is ephemeral, which is the split the sidebar renders.
 */
function sectionRowsForSidebarOrder(rows: readonly PresetEditorSeedRow[]): {
  permanentRows: PresetEditorSeedRow[];
  ephemeralRows: PresetEditorSeedRow[];
} {
  const permanentRows = rows.filter((row) => !row.optional);
  const ephemeralByRole = new Map(
    rows.filter((row) => row.optional).map((row) => [row.role, row] as const)
  );
  const ephemeralRows = sortAgentRolesByClass([...ephemeralByRole.keys()])
    .map((role) => ephemeralByRole.get(role))
    .filter((row): row is PresetEditorSeedRow => row !== undefined);
  return { permanentRows, ephemeralRows };
}

/** Surface 2: the preset editor for create and edit. One broad edit, then per-agent edits, then one save. */
// fallow-ignore-next-line complexity
export function PresetEditorDialog(props: PresetEditorDialogProps) {
  const initialName =
    props.mode === 'edit'
      ? (props.presets.find((preset) => preset.presetId === props.editingPresetId)?.name ?? '')
      : '';
  const [name, setName] = useState(initialName);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rows, setRows] = useState<PresetEditorSeedRow[]>([]);
  const [seedRows, setSeedRows] = useState<PresetEditorSeedRow[]>([]);
  const [agentSearch, setAgentSearch] = useState('');
  const [broadHarness, setBroadHarness] = useState('');
  const [broadModel, setBroadModel] = useState('');
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // The dialog focuses and selects the name on the next frame after open.
  useEffect(() => {
    if (!props.open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [props.open]);

  // Reset form state on every open, then seed each row once when the seed
  // read resolves. Render-phase adjustment keeps one reset per open.
  const openKey = props.open ? `${props.mode}|${props.editingPresetId ?? ''}` : null;
  const [prevOpenKey, setPrevOpenKey] = useState<string | null>(null);
  const [seededKey, setSeededKey] = useState<string | null>(null);
  if (openKey !== prevOpenKey) {
    setPrevOpenKey(openKey);
    setName(initialName);
    setTouched(false);
    setSaving(false);
    setActionError(null);
    setBroadHarness('');
    setBroadModel('');
    setAgentSearch('');
    setAppliedStatus(null);
    setConfirmingDiscard(false);
    if (props.open && props.seeds) {
      const seeded = [...props.seeds];
      setRows(seeded);
      setSeedRows(seeded);
      setSeededKey(openKey);
    } else {
      setRows([]);
      setSeedRows([]);
      setSeededKey(null);
    }
  } else if (props.open && props.seeds && seededKey !== openKey) {
    const seeded = [...props.seeds];
    setRows(seeded);
    setSeedRows(seeded);
    setSeededKey(openKey);
  }

  const validation = validatePresetName({ raw: name, maxLength: props.limits.nameMaxLength });
  const existing = findPresetByName(
    props.presets.filter((preset) => preset.presetId !== props.editingPresetId),
    name
  );
  const replaces = existing !== null;
  const atLimit =
    props.mode === 'create' && !replaces && props.presets.length >= props.limits.presetLimit;
  const showValidation = touched && !validation.ok;

  const remoteRows = rows.filter((row) => row.agentType === 'remote');
  // Filtering only narrows the presented rows; `rows` keeps every value.
  const searchQuery = agentSearch.trim().toLowerCase();
  const visibleRows = searchQuery
    ? rows.filter((row) => row.role.toLowerCase().includes(searchQuery))
    : rows;
  const { permanentRows, ephemeralRows } = sectionRowsForSidebarOrder(visibleRows);
  const isComplete = (row: PresetEditorSeedRow) => row.agentHarness !== '' && row.model !== '';
  const completeRows = remoteRows.filter(isComplete);
  // A permanent row must be complete. An optional row blocks only when partial.
  const blockingRows = remoteRows.filter((row) => {
    if (isComplete(row)) return false;
    const isPartial = (row.agentHarness !== '') !== (row.model !== '');
    return isPartial || !row.optional;
  });
  const blockingRoleList = blockingRows.map((row) => row.role).join(', ');
  const isLoading = props.seeds === undefined && props.loadError === null;
  const canSubmit =
    validation.ok &&
    !atLimit &&
    !saving &&
    !props.loadError &&
    (props.seeds?.length ?? 0) > 0 &&
    completeRows.length > 0 &&
    blockingRows.length === 0;

  const isDirty =
    name !== initialName ||
    broadHarness !== '' ||
    broadModel !== '' ||
    rows.length !== seedRows.length ||
    rows.some(
      (row, index) =>
        seedRows[index] !== undefined &&
        (row.agentHarness !== seedRows[index].agentHarness || row.model !== seedRows[index].model)
    );

  const requestClose = () => {
    if (saving) return;
    if (isDirty && !confirmingDiscard) {
      setConfirmingDiscard(true);
      return;
    }
    props.onClose();
  };

  const changeRowHarness = (role: string, agentHarness: string) => {
    setAppliedStatus(null);
    setRows((prev) =>
      prev.map((row) => (row.role === role ? { ...row, agentHarness, model: '' } : row))
    );
  };

  const changeRowModel = (role: string, model: string) => {
    setAppliedStatus(null);
    setRows((prev) => prev.map((row) => (row.role === role ? { ...row, model } : row)));
  };

  const applyToTeam = () => {
    if (!broadHarness || !broadModel || saving) return;
    setRows((prev) =>
      prev.map((row) =>
        row.agentType === 'remote' ? { ...row, agentHarness: broadHarness, model: broadModel } : row
      )
    );
    setAppliedStatus(`Applied to ${remoteRows.length} agents.`);
  };

  // fallow-ignore-next-line complexity
  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setActionError(null);
    try {
      const entries = completeRows.map((row) => ({
        role: row.role,
        agentHarness: row.agentHarness,
        model: row.model,
      }));
      const result = await props.onSubmit(name.trim(), entries);
      switch (result.outcome) {
        case 'saved':
          props.onClose();
          return;
        case 'invalid_name':
        case 'invalid_entries':
        case 'stale_preset':
        case 'limit_reached':
        case 'no_configuration':
          setActionError(result.message);
          break;
        case 'unavailable':
          setActionError(result.reason.message);
          break;
      }
    } catch {
      setActionError('Could not save the preset.');
    } finally {
      setSaving(false);
    }
  };

  // Each control gets its own full-width line so long model labels stay readable.
  // fallow-ignore-next-line complexity
  const renderRow = (row: PresetEditorSeedRow) => (
    <div
      key={row.role}
      data-testid={`preset-editor-row-${row.role}`}
      className="flex flex-col gap-2"
    >
      <span className="text-xs font-bold text-chatroom-text-primary">{row.role}</span>
      {row.agentType === 'custom' ? (
        <div className="border border-chatroom-border bg-chatroom-bg-tertiary px-2 py-2 text-[10px] text-chatroom-text-muted opacity-50">
          Custom agent — not included in presets
        </div>
      ) : (
        <>
          <div data-testid="preset-editor-row-harness" className="min-w-0 w-full">
            <HarnessHarnessSelect
              harnesses={[...props.harnesses]}
              value={row.agentHarness}
              onValueChange={(harness) => changeRowHarness(row.role, harness)}
              disabled={saving}
            />
          </div>
          <div data-testid="preset-editor-row-model" className="min-w-0 w-full">
            <ModelPickerField
              machineId={props.machineId}
              harness={row.agentHarness || null}
              availableModels={[...(props.modelsByHarness[row.agentHarness] ?? [])]}
              value={row.model}
              onValueChange={(model) => changeRowModel(row.role, model)}
              isLoading={props.modelsLoading}
              disabled={saving || !row.agentHarness}
              triggerVariant="chatroom"
            />
          </div>
        </>
      )}
    </div>
  );

  const broadControls = (
    <div data-testid="preset-editor-broad" className="space-y-2">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary">
        Apply to team
      </span>
      <div className="flex flex-col gap-2">
        <div data-testid="preset-editor-broad-harness" className="min-w-0 w-full">
          <HarnessHarnessSelect
            harnesses={[...props.harnesses]}
            value={broadHarness}
            onValueChange={(harness) => {
              setAppliedStatus(null);
              setBroadHarness(harness);
              setBroadModel('');
            }}
            disabled={saving}
          />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div data-testid="preset-editor-broad-model" className="min-w-0 flex-1">
            <ModelPickerField
              machineId={props.machineId}
              harness={broadHarness || null}
              availableModels={[...(props.modelsByHarness[broadHarness] ?? [])]}
              value={broadModel}
              onValueChange={(model) => {
                setAppliedStatus(null);
                setBroadModel(model);
              }}
              isLoading={props.modelsLoading}
              disabled={saving || !broadHarness}
              triggerVariant="chatroom"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={applyToTeam}
            disabled={
              saving ||
              !broadHarness ||
              !broadModel ||
              props.seeds === undefined ||
              props.seeds.length === 0 ||
              remoteRows.length === 0
            }
            data-testid="preset-editor-apply-team"
            className="shrink-0"
          >
            Apply to team
          </Button>
        </div>
      </div>
      {appliedStatus ? (
        <p
          role="status"
          data-testid="preset-editor-applied-status"
          className="text-[10px] leading-4 text-chatroom-status-success"
        >
          {appliedStatus}
        </p>
      ) : null}
    </div>
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
    >
      <DialogContent
        data-testid="preset-editor-dialog"
        showCloseButton={!saving && !confirmingDiscard}
        finalFocus={props.finalFocusRef}
        onEscapeKeyDown={(event) => {
          if (saving) {
            event.preventDefault();
            return;
          }
          if (isDirty && !confirmingDiscard) {
            event.preventDefault();
            setConfirmingDiscard(true);
          }
        }}
        className="flex h-[min(82dvh,40rem)] flex-col min-h-0 max-h-[calc(100dvh-2rem)] sm:max-w-4xl sm:max-h-[calc(100dvh-4rem)]"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{props.mode === 'edit' ? 'Edit preset' : 'Create preset'}</DialogTitle>
          <DialogDescription className="text-xs">
            Set one pair for the team, then adjust agents.
          </DialogDescription>
        </DialogHeader>

        <div className="shrink-0 space-y-1">
          <label
            htmlFor="preset-name-input"
            className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary"
          >
            Name
          </label>
          <div className="flex items-center gap-2">
            <Input
              id="preset-name-input"
              ref={inputRef}
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setTouched(true);
                setActionError(null);
              }}
              disabled={saving}
              aria-invalid={showValidation ? true : undefined}
              aria-describedby="preset-name-meta"
              placeholder="e.g. Deep work"
              data-testid="preset-name-input"
              className={cn(
                'h-9 min-w-0 flex-1 border border-chatroom-border bg-chatroom-bg-secondary px-2 text-xs font-bold text-chatroom-text-primary rounded-none outline-none placeholder:font-normal placeholder:text-chatroom-text-muted focus-visible:ring-0 focus-visible:border-chatroom-border-strong disabled:opacity-50',
                showValidation && 'border-chatroom-status-error'
              )}
            />
            <span
              data-testid="preset-name-counter"
              className={cn(
                'w-12 shrink-0 text-right text-[10px] font-mono tabular-nums',
                showValidation ? 'text-chatroom-status-error' : 'text-chatroom-text-muted'
              )}
            >
              {name.trim().length}/{props.limits.nameMaxLength}
            </span>
          </div>
          <div id="preset-name-meta" className="space-y-1">
            {showValidation && !validation.ok ? (
              <p
                role="alert"
                data-testid="preset-name-error"
                className="text-[10px] leading-4 text-chatroom-status-error"
              >
                {validation.message}
              </p>
            ) : null}
            {replaces && !showValidation ? (
              <p
                data-testid="preset-replace-warning"
                className="flex items-start gap-1 text-[10px] leading-4 text-chatroom-status-warning"
              >
                <AlertTriangle size={12} aria-hidden className="mt-0.5 shrink-0" />A preset named “
                {existing.name}” exists. Saving replaces it for this machine and team.
              </p>
            ) : null}
            {atLimit ? (
              <p
                data-testid="preset-limit-warning"
                className="text-[10px] leading-4 text-chatroom-status-warning"
              >
                You have {props.limits.presetLimit} presets. Delete one before you save a new
                preset.
              </p>
            ) : null}
            {actionError ? (
              <p
                role="alert"
                data-testid="preset-save-error"
                className="text-[10px] leading-4 text-chatroom-status-error"
              >
                {actionError}
              </p>
            ) : null}
          </div>
        </div>

        {props.seeds !== undefined && props.seeds.length > 0 && !props.loadError ? (
          <div className="shrink-0 space-y-1">
            <label
              htmlFor="preset-agent-search-input"
              className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary"
            >
              Search agents
            </label>
            <Input
              id="preset-agent-search-input"
              type="search"
              value={agentSearch}
              onChange={(event) => setAgentSearch(event.target.value)}
              disabled={saving}
              placeholder="Search agents..."
              data-testid="preset-editor-agent-search"
              className="h-9 w-full border border-chatroom-border bg-chatroom-bg-secondary px-2 text-xs font-bold text-chatroom-text-primary rounded-none outline-none placeholder:font-normal placeholder:text-chatroom-text-muted focus-visible:ring-0 focus-visible:border-chatroom-border-strong disabled:opacity-50"
            />
          </div>
        ) : null}

        <DialogScrollBody data-testid="preset-editor-scroll-body" className="space-y-4">
          {props.loadError ? (
            <p
              role="alert"
              data-testid="preset-editor-error"
              className="text-[10px] leading-4 text-chatroom-status-error"
            >
              {props.loadError}
            </p>
          ) : isLoading ? (
            <div className="flex flex-col items-center gap-2 py-8">
              <ChatroomLoader size="lg" />
              <p className="text-xs text-chatroom-text-muted">Loading agents...</p>
            </div>
          ) : props.seeds !== undefined && props.seeds.length === 0 ? (
            <>
              {broadControls}
              <p data-testid="preset-editor-empty" className="text-xs text-chatroom-text-muted">
                No agents in this team.
              </p>
            </>
          ) : (
            <>
              {broadControls}
              <div className="space-y-2">
                {permanentRows.length > 0 ? (
                  <>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary">
                      Agents
                    </span>
                    {permanentRows.map(renderRow)}
                  </>
                ) : null}
                {ephemeralRows.length > 0 ? (
                  <>
                    <div
                      data-testid="preset-editor-ephemeral-header"
                      className="border-t border-chatroom-border py-2 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted"
                    >
                      Ephemeral ({ephemeralRows.length})
                    </div>
                    {ephemeralRows.map(renderRow)}
                  </>
                ) : null}
                {visibleRows.length === 0 && searchQuery ? (
                  <p
                    data-testid="preset-editor-no-matches"
                    className="text-xs text-chatroom-text-muted"
                  >
                    {`No agents match \u201c${agentSearch.trim()}\u201d.`}
                  </p>
                ) : null}
                {blockingRows.length > 0 ? (
                  <p
                    data-testid="preset-editor-incomplete-hint"
                    className="text-[10px] leading-4 text-chatroom-status-warning"
                  >
                    Select a harness and model for: {blockingRoleList}.
                  </p>
                ) : null}
              </div>
            </>
          )}
        </DialogScrollBody>

        <DialogFooter className="shrink-0">
          {confirmingDiscard ? (
            <>
              <p className="w-full text-left text-xs font-bold text-chatroom-text-primary sm:w-auto">
                Discard your changes?
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmingDiscard(false)}
                data-testid="preset-editor-keep-editing"
                className="w-full sm:w-auto"
              >
                Keep editing
              </Button>
              <Button
                type="button"
                onClick={() => props.onClose()}
                data-testid="preset-editor-discard"
                className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
              >
                Discard changes
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={requestClose}
                disabled={saving}
                className="w-full sm:w-auto"
                data-testid="preset-save-cancel"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={submit}
                disabled={!canSubmit}
                aria-busy={saving}
                data-testid="preset-save-submit"
                className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
              >
                {saving ? (
                  <>
                    <Loader2 size={14} aria-hidden className="animate-spin" />
                    Saving...
                  </>
                ) : (
                  'Save preset'
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

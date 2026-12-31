/**
 * Model preset copy and derived counts.
 *
 * Every user-facing string and every derived value the preset surfaces render
 * lives here, so the unit and end-to-end tests assert one source. Backend
 * reason messages are rendered verbatim; this module never rewrites them.
 */

import type {
  AgentModelPresetPreviewSlot,
  AgentModelPresetSlotResult,
} from '../types/modelPresets';

export interface PresetNameValidation {
  ok: boolean;
  message?: string;
}

/** Trim first, then enforce the backend limit. */
export function validatePresetName(args: { raw: string; maxLength: number }): PresetNameValidation {
  const name = args.raw.trim();
  if (name.length === 0) return { ok: false, message: 'Enter a preset name.' };
  if (name.length > args.maxLength) {
    return { ok: false, message: `Use ${args.maxLength} characters or fewer.` };
  }
  return { ok: true };
}

/** Case-insensitive lookup that returns the stored preset, so copy keeps its case. */
export function findPresetByName<T extends { name: string }>(
  presets: readonly T[],
  raw: string
): T | null {
  const key = raw.trim().toLowerCase();
  return presets.find((preset) => preset.name.trim().toLowerCase() === key) ?? null;
}

/** The lead sentence of the reviewed apply dialog. */
const PLAN_LEAD_PARTS = [
  { kind: 'change', singular: 'agent will change', plural: 'agents will change' },
  { kind: 'configure', singular: 'agent will be configured', plural: 'agents will be configured' },
  { kind: 'unchanged', singular: 'is already the same', plural: 'are already the same' },
  { kind: 'failed', singular: 'role cannot be applied', plural: 'roles cannot be applied' },
] as const;

function formatPlanPart(count: number, singular: string, pluralForm: string): string | null {
  if (count === 0) return null;
  return count === 1 ? `1 ${singular}` : `${count} ${pluralForm}`;
}

/**
 * The lead sentence of the reviewed apply dialog. Only the slot kind is read,
 * so the caller does not need to build a complete preview slot.
 */
export function describePresetPlanLead(
  slots: readonly { kind: AgentModelPresetPreviewSlot['kind'] }[]
): string {
  if (slots.every((slot) => slot.kind === 'unchanged')) {
    return 'Every agent already matches this preset.';
  }
  const parts = PLAN_LEAD_PARTS.map((part) =>
    formatPlanPart(
      slots.filter((slot) => slot.kind === part.kind).length,
      part.singular,
      part.plural
    )
  ).filter((part): part is string => part !== null);

  if (parts.length === 0) return 'Every agent already matches this preset.';
  if (parts.length === 1) return `${parts[0]}.`;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}.`;
}

export interface PresetPlanSlotStatus {
  label: string;
  className: string;
}

const PRESET_PLAN_STATUS_LABEL: Record<AgentModelPresetPreviewSlot['kind'], string> = {
  change: 'Will change',
  configure: 'Will be configured',
  unchanged: 'Already the same',
  failed: 'Cannot be applied',
};

const PRESET_PLAN_STATUS_CLASS: Record<AgentModelPresetPreviewSlot['kind'], string> = {
  change: 'text-chatroom-status-warning',
  configure: 'text-chatroom-status-info',
  unchanged: 'text-chatroom-text-muted',
  failed: 'text-chatroom-status-error',
};

/**
 * The status label and text colour for one plan slot. A failed slot renders
 * the backend reason verbatim instead of the generic label.
 */
export function describePresetPlanSlotStatus(
  slot: Pick<AgentModelPresetPreviewSlot, 'kind' | 'reason'>
): PresetPlanSlotStatus {
  if (slot.kind === 'failed' && slot.reason?.message) {
    return { label: slot.reason.message, className: PRESET_PLAN_STATUS_CLASS.failed };
  }
  return {
    label: PRESET_PLAN_STATUS_LABEL[slot.kind],
    className: PRESET_PLAN_STATUS_CLASS[slot.kind],
  };
}

const PRESET_OUTCOME_LABEL: Record<AgentModelPresetSlotResult['outcome'], string> = {
  requested: 'REQUESTED',
  saved: 'SAVED',
  unchanged: 'UNCHANGED',
  failed: 'FAILED',
};

const PRESET_OUTCOME_CLASS: Record<AgentModelPresetSlotResult['outcome'], string> = {
  requested: 'text-chatroom-status-info',
  saved: 'text-chatroom-status-success',
  unchanged: 'text-chatroom-text-muted',
  failed: 'text-chatroom-status-error',
};

export interface PresetApplySummaryModel {
  name: string;
  slots: readonly AgentModelPresetSlotResult[];
}

export interface PresetApplySummaryRow {
  role: string;
  label: string;
  className: string;
  reason?: string;
}

/** The counts line and per-role rows for the inline summary. */
function countOutcomes(slots: readonly AgentModelPresetSlotResult[]) {
  return {
    requested: slots.filter((slot) => slot.outcome === 'requested').length,
    saved: slots.filter((slot) => slot.outcome === 'saved').length,
    unchanged: slots.filter((slot) => slot.outcome === 'unchanged').length,
    failed: slots.filter((slot) => slot.outcome === 'failed').length,
  };
}

function formatCountsLine(counts: ReturnType<typeof countOutcomes>, allUnchanged: boolean): string {
  if (allUnchanged) return 'Every agent already matched this preset.';
  const parts: [number, string][] = [
    [counts.requested, 'requested'],
    [counts.saved, 'saved'],
    [counts.unchanged, 'unchanged'],
    [counts.failed, 'failed'],
  ];
  return parts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(' · ');
}

function toSummaryRows(
  slots: readonly AgentModelPresetSlotResult[],
  allUnchanged: boolean
): PresetApplySummaryRow[] {
  if (allUnchanged) return [];
  return slots.map((slot) => ({
    role: slot.role,
    label: PRESET_OUTCOME_LABEL[slot.outcome],
    className: PRESET_OUTCOME_CLASS[slot.outcome],
    ...(slot.reason ? { reason: slot.reason.message } : {}),
  }));
}

/** The counts line and per-role rows for the inline summary. */
export function describePresetApplySummary(summary: PresetApplySummaryModel): {
  hasFailure: boolean;
  countsLine: string;
  rows: PresetApplySummaryRow[];
} {
  const counts = countOutcomes(summary.slots);
  const allUnchanged = summary.slots.every((slot) => slot.outcome === 'unchanged');
  return {
    hasFailure: counts.failed > 0,
    countsLine: formatCountsLine(counts, allUnchanged),
    rows: toSummaryRows(summary.slots, allUnchanged),
  };
}

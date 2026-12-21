/**
 * Apply-to-machine copy and derived counts.
 *
 * Every user-facing string and every derived value the apply-to-machine
 * surfaces render lives here, so the unit and end-to-end tests assert one
 * source. Backend reason messages are rendered verbatim; this module never
 * rewrites them.
 */

import type {
  ApplyToMachinePlan,
  ApplyToMachinePlanCounts,
  ApplyToMachinePlanTarget,
  ApplyToMachineResult,
  ApplyToMachineTargetOutcome,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

import { describeError } from '@/lib/errors';

export const APPLY_TO_MACHINE_COPY = {
  triggerLabel: 'Apply to machine',
  pickerTitle: 'Apply to machine',
  optionLabel: 'Apply to machine',
  optionDescription:
    "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine.",
  checking: 'Checking chatrooms…',
  allMatching: 'Every other active chatroom on this machine already matches this chatroom.',
  noTargets: 'No other active chatrooms use this machine.',
  noSavedSettingsNote:
    'This chatroom has no saved agent settings, so only the team will be copied.',
  unavailableNoTeam: 'Select a team in this chatroom first.',
  unavailableNoWorkspace:
    'This chatroom has no active workspace. Open a workspace on the machine first.',
  unavailableMachineNotOwned: "This workspace's machine is not registered to you.",
  planErrorFallback: 'Could not check the other chatrooms. Try again.',
  applyErrorFallback: 'Could not apply to the other chatrooms. Try again.',
  dialogTitle: 'Apply to other chatrooms on this machine?',
  dialogTeamLabel: 'Team',
  dialogWorkspaceLabel: 'Workspace',
  dialogLoading: 'Checking chatrooms…',
  staleSource: 'The current chatroom changed while you were reviewing. Nothing was applied.',
  staleTargetReason: 'Changed while you were reviewing — skipped.',
  reviewAgain: 'Review again',
  cancel: 'Cancel',
  applying: 'Applying…',
  summaryHeader: 'Applied to chatrooms on this machine',
  summaryDismiss: 'Dismiss apply summary',
  noChatroomsChanged: 'No chatrooms changed',
} as const;

const UNAVAILABLE_COPY: Record<ApplyToMachineUnavailableCode, string> = {
  no_team: APPLY_TO_MACHINE_COPY.unavailableNoTeam,
  no_workspace: APPLY_TO_MACHINE_COPY.unavailableNoWorkspace,
  machine_not_owned: APPLY_TO_MACHINE_COPY.unavailableMachineNotOwned,
};

/** The inline unavailable reason for the sidebar. null when the plan is healthy. */
export function mapApplyToMachineUnavailable(
  unavailable: { code: ApplyToMachineUnavailableCode; message: string } | null,
  queryError: unknown
): string | null {
  if (queryError) {
    return describeError(queryError, { fallback: APPLY_TO_MACHINE_COPY.planErrorFallback }).message;
  }
  if (!unavailable) return null;
  // A backend code outside the union keeps the backend text.
  return UNAVAILABLE_COPY[unavailable.code] ?? unavailable.message;
}

/** Error text for a thrown apply failure, through describeError only. */
export function describeApplyToMachineError(error: unknown): string {
  return describeError(error, { fallback: APPLY_TO_MACHINE_COPY.applyErrorFallback }).message;
}

function plural(n: number, singular: string, pluralForm: string): string {
  return n === 1 ? `1 ${singular}` : `${n} ${pluralForm}`;
}

function applyToMachineChangeCount(counts: ApplyToMachinePlanCounts): number {
  return counts.teamSwitched + counts.agentSettingsUpdated;
}

export function applyToMachinePrimaryLabel(changeCount: number): string {
  return changeCount === 1 ? 'Apply to 1 chatroom' : `Apply to ${changeCount} chatrooms`;
}

export interface ApplyToMachinePickerView {
  optionEnabled: boolean;
  statusLine: string | null;
  showNoSavedSettingsNote: boolean;
  changeCount: number;
}

/** The popover option state, one source for the copy and the enablement. */
// fallow-ignore-next-line complexity
export function describeApplyToMachinePicker(
  plan: ApplyToMachinePlan | undefined,
  isLoading: boolean
): ApplyToMachinePickerView {
  if (isLoading || !plan || plan.unavailable) {
    return {
      optionEnabled: false,
      statusLine: APPLY_TO_MACHINE_COPY.checking,
      showNoSavedSettingsNote: false,
      changeCount: 0,
    };
  }
  const changeCount = applyToMachineChangeCount(plan.counts);
  if (plan.targets.length === 0) {
    return {
      optionEnabled: false,
      statusLine: APPLY_TO_MACHINE_COPY.noTargets,
      showNoSavedSettingsNote: false,
      changeCount,
    };
  }
  if (changeCount === 0) {
    return {
      optionEnabled: false,
      statusLine: APPLY_TO_MACHINE_COPY.allMatching,
      showNoSavedSettingsNote: false,
      changeCount,
    };
  }
  return {
    optionEnabled: true,
    statusLine: null,
    showNoSavedSettingsNote: !plan.source.hasSavedSettings && plan.counts.teamSwitched > 0,
    changeCount,
  };
}

export interface ApplyToMachinePlanCountLines {
  changeCount: number;
  changeCountsLine: string;
  agentCountsLine: string | null;
}

// fallow-ignore-next-line complexity
export function describeApplyToMachinePlanCounts(
  counts: ApplyToMachinePlanCounts
): ApplyToMachinePlanCountLines {
  const changeCount = applyToMachineChangeCount(counts);
  const changeParts = [
    counts.teamSwitched > 0 ? `${counts.teamSwitched} team switched` : null,
    counts.agentSettingsUpdated > 0
      ? `${counts.agentSettingsUpdated} agent settings updated`
      : null,
    counts.alreadyMatching > 0 ? `${counts.alreadyMatching} already matching` : null,
    counts.skipped > 0 ? `${counts.skipped} skipped` : null,
  ].filter((part): part is string => part !== null);
  const agentParts = [
    counts.runningAgentsToStop > 0
      ? plural(counts.runningAgentsToStop, 'running agent will stop', 'running agents will stop')
      : null,
    counts.runningAgentsToRestart > 0
      ? plural(
          counts.runningAgentsToRestart,
          'running agent will restart',
          'running agents will restart'
        )
      : null,
  ].filter((part): part is string => part !== null);
  return {
    changeCount,
    changeCountsLine: changeParts.join(' · '),
    agentCountsLine: agentParts.length > 0 ? agentParts.join(' · ') : null,
  };
}

const PLAN_TARGET_LABEL: Record<ApplyToMachinePlanTarget['kind'], string> = {
  team_switch: 'switches team',
  update: 'updates agent settings',
  unchanged: 'already matches',
  skipped: 'skipped',
};

const PLAN_TARGET_CLASS: Record<ApplyToMachinePlanTarget['kind'], string> = {
  team_switch: 'text-chatroom-status-info',
  update: 'text-chatroom-status-info',
  unchanged: 'text-chatroom-text-muted',
  skipped: 'text-chatroom-text-muted',
};

export interface ApplyToMachineTargetRow {
  chatroomId: string;
  displayName: string;
  label: string;
  labelClassName: string;
  reason?: string;
  reasonClassName?: string;
}

export function planTargetRows(plan: ApplyToMachinePlan): ApplyToMachineTargetRow[] {
  return plan.targets.map((target) => ({
    chatroomId: target.chatroomId,
    displayName: target.displayName,
    label: PLAN_TARGET_LABEL[target.kind],
    labelClassName: PLAN_TARGET_CLASS[target.kind],
    ...(target.reason
      ? { reason: target.reason, reasonClassName: 'text-chatroom-status-warning' }
      : {}),
  }));
}

export function switchConsequence(teamName: string): string {
  return `Chatrooms on a different team are switched to ${teamName}. Every running agent in those chatrooms stops and nothing restarts automatically.`;
}

export function sameTeamConsequence(teamName: string): string {
  return `In chatrooms already on ${teamName}, a running agent whose harness or model changes restarts. Agents that are not running are saved only.`;
}

const OUTCOME_LABEL: Record<ApplyToMachineTargetOutcome, string> = {
  team_switched: 'TEAM SWITCHED',
  updated: 'UPDATED',
  restarted: 'RESTARTED',
  saved: 'SAVED',
  failed: 'FAILED',
  skipped: 'SKIPPED',
  unchanged: 'UNCHANGED',
};

const OUTCOME_CLASS: Record<ApplyToMachineTargetOutcome, string> = {
  team_switched: 'text-chatroom-status-info',
  updated: 'text-chatroom-status-success',
  restarted: 'text-chatroom-status-info',
  saved: 'text-chatroom-status-success',
  failed: 'text-chatroom-status-error',
  skipped: 'text-chatroom-text-muted',
  unchanged: 'text-chatroom-text-muted',
};

export interface ApplyToMachineSummaryRow {
  chatroomId: string;
  displayName: string;
  label: string;
  labelClassName: string;
  reason?: string;
  reasonClassName?: string;
  failedRoles: readonly { role: string; reason: string }[];
}

export interface ApplyToMachineSummaryView {
  hasFailure: boolean;
  countsLine: string;
  rows: ApplyToMachineSummaryRow[];
}

const CHANGED_OUTCOMES: ReadonlySet<ApplyToMachineTargetOutcome> = new Set([
  'team_switched',
  'updated',
  'restarted',
  'saved',
]);

// fallow-ignore-next-line complexity
export function describeApplyToMachineSummary(
  result: Extract<ApplyToMachineResult, { outcome: 'complete' }>
): ApplyToMachineSummaryView {
  const targets = result.targets;
  const changed = targets.filter((t) => CHANGED_OUTCOMES.has(t.outcome)).length;
  const matched = targets.filter((t) => t.outcome === 'unchanged').length;
  const skipped = targets.filter((t) => t.outcome === 'skipped').length;
  const failed = targets.filter(
    (t) => t.outcome === 'failed' || (t.failedRoles?.length ?? 0) > 0
  ).length;

  const countsParts = [
    changed > 0 ? plural(changed, 'chatroom changed', 'chatrooms changed') : null,
    matched > 0 ? `${matched} already matched` : null,
    skipped > 0 ? `${skipped} skipped` : null,
  ].filter((part): part is string => part !== null);
  const countsLine =
    countsParts.length > 0 ? countsParts.join(' · ') : APPLY_TO_MACHINE_COPY.noChatroomsChanged;

  const rows: ApplyToMachineSummaryRow[] = targets.map((target) => ({
    chatroomId: target.chatroomId,
    displayName: target.displayName,
    label: OUTCOME_LABEL[target.outcome],
    labelClassName: OUTCOME_CLASS[target.outcome],
    ...(target.reason
      ? {
          reason: target.reason,
          reasonClassName:
            target.outcome === 'failed'
              ? 'text-chatroom-status-error'
              : 'text-chatroom-status-warning',
        }
      : {}),
    failedRoles: target.failedRoles ?? [],
  }));

  return { hasFailure: failed > 0, countsLine, rows };
}

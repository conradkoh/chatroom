/**
 * Apply-to-machine copy and derived view helpers.
 *
 * Every user-facing string and every derived value the apply-to-machine
 * surfaces render lives here, so the unit and end-to-end tests assert one
 * source. Backend reason messages are rendered verbatim; this module never
 * rewrites them.
 */

import type {
  ApplyToMachineRun,
  ApplyToMachineTargetJob,
  ApplyToMachineTargetOutcome,
  ApplyToMachineUnavailable,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

import { describeError } from '@/lib/errors';

export const APPLY_TO_MACHINE_COPY = {
  triggerLabel: 'Apply to machine',
  pickerTitle: 'Apply to machine',
  optionLabel: 'Apply to machine',
  optionDescription:
    "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine.",
  noSavedSettingsNote:
    'This chatroom has no saved agent settings, so only the team will be copied.',
  dialogTitle: 'Apply to other chatrooms on this machine?',
  dialogTeamLabel: 'Team',
  dialogWorkspaceLabel: 'Workspace',
  dialogRunNote:
    'Every other active chatroom on this machine is updated one at a time in the background. You can cancel it while it runs.',
  confirmLabel: 'Apply to chatrooms on this machine',
  starting: 'Starting…',
  cancel: 'Cancel',
  inProgress: 'An apply to machine is already running on this machine.',
  startErrorFallback: 'Could not start the apply. Try again.',
  actionErrorFallback: 'Could not update the apply. Try again.',
  unavailableNoTeam: 'Select a team in this chatroom first.',
  unavailableNoWorkspace:
    'This chatroom has no active workspace. Open a workspace on the machine first.',
  unavailableMachineNotOwned: "This workspace's machine is not registered to you.",
  runHeader: 'Apply to machine',
  progressDiscovering: 'Finding chatrooms on this machine…',
  progressAriaLabel: 'Apply progress',
  cancelRun: 'Cancel apply',
  stopConfirmTitle: 'Stop applying?',
  stopKeep: 'Keep applying',
  stopConfirm: 'Stop apply',
  cancellingRun: 'Cancelling…',
  summaryHeader: 'Applied to chatrooms on this machine',
  cancelledRun: 'Apply cancelled',
  staleRunHeader: 'Apply stopped',
  failedRunHeader: 'Apply failed',
  staleSourceRun: 'The current chatroom changed before all chatrooms were updated.',
  failedRun: 'Could not finish applying to all chatrooms.',
  summaryDismiss: 'Dismiss apply summary',
  noChatroomsChanged: 'No chatrooms changed',
  noTargets: 'No other active chatrooms use this machine.',
  loadMore: 'Load more',
  targetsLoadingLabel: 'Loading chatrooms',
  notAppliedLabel: 'NOT APPLIED',
} as const;

const UNAVAILABLE_COPY: Record<ApplyToMachineUnavailableCode, string> = {
  no_team: APPLY_TO_MACHINE_COPY.unavailableNoTeam,
  no_workspace: APPLY_TO_MACHINE_COPY.unavailableNoWorkspace,
  machine_not_owned: APPLY_TO_MACHINE_COPY.unavailableMachineNotOwned,
};

/** Fixed copy for a typed start unavailable result; an unknown code keeps backend text. */
export function mapApplyToMachineUnavailable(unavailable: ApplyToMachineUnavailable): string {
  return UNAVAILABLE_COPY[unavailable.code] ?? unavailable.message;
}

/** Error text for a thrown start failure, through describeError only. */
export function describeApplyToMachineStartError(error: unknown): string {
  return describeError(error, { fallback: APPLY_TO_MACHINE_COPY.startErrorFallback }).message;
}

/** Error text for a thrown cancel or dismiss failure, through describeError only. */
export function describeApplyToMachineActionError(error: unknown): string {
  return describeError(error, { fallback: APPLY_TO_MACHINE_COPY.actionErrorFallback }).message;
}

function plural(n: number, singular: string, pluralForm: string): string {
  return n === 1 ? `1 ${singular}` : `${n} ${pluralForm}`;
}

export function describeApplyToMachineProgress(run: ApplyToMachineRun): string {
  if (run.status === 'discovering') {
    return run.counts.total > 0
      ? `${APPLY_TO_MACHINE_COPY.progressDiscovering} ${run.counts.total} found`
      : APPLY_TO_MACHINE_COPY.progressDiscovering;
  }
  const done = Math.max(run.counts.total - run.counts.pending, 0);
  return `Applying to chatrooms… ${done} of ${run.counts.total} done`;
}

export function applyToMachineProgressValue(run: ApplyToMachineRun): {
  value: number;
  max: number;
} {
  const max = Math.max(run.counts.total, 1);
  if (run.status === 'discovering') return { value: 0, max };
  return { value: Math.max(run.counts.total - run.counts.pending, 0), max };
}

// fallow-ignore-next-line complexity
// fallow-ignore-next-line unused-export complexity
export function describeApplyToMachineRunCounts(run: ApplyToMachineRun): string {
  const { counts } = run;
  if (counts.total === 0) {
    return run.status === 'complete'
      ? APPLY_TO_MACHINE_COPY.noTargets
      : APPLY_TO_MACHINE_COPY.noChatroomsChanged;
  }
  const parts = [
    counts.changed > 0 ? plural(counts.changed, 'chatroom changed', 'chatrooms changed') : null,
    counts.unchanged > 0 ? `${counts.unchanged} already matched` : null,
    counts.skipped > 0 ? `${counts.skipped} skipped` : null,
    counts.failed > 0 ? `${counts.failed} failed` : null,
    run.status !== 'complete' && counts.pending > 0 ? `${counts.pending} not applied` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : APPLY_TO_MACHINE_COPY.noChatroomsChanged;
}

export interface ApplyToMachineTerminalView {
  role: 'alert' | 'status';
  tone: 'error' | 'success' | 'neutral';
  header: string;
  message: string | null;
  countsLine: string;
}

// fallow-ignore-next-line complexity
export function describeApplyToMachineTerminal(
  run: ApplyToMachineRun
): ApplyToMachineTerminalView | null {
  if (run.status === 'discovering' || run.status === 'running') return null;
  const header =
    run.status === 'complete'
      ? APPLY_TO_MACHINE_COPY.summaryHeader
      : run.status === 'cancelled'
        ? APPLY_TO_MACHINE_COPY.cancelledRun
        : run.status === 'stale_source'
          ? APPLY_TO_MACHINE_COPY.staleRunHeader
          : APPLY_TO_MACHINE_COPY.failedRunHeader;
  const message =
    run.status === 'stale_source'
      ? APPLY_TO_MACHINE_COPY.staleSourceRun
      : run.status === 'failed'
        ? APPLY_TO_MACHINE_COPY.failedRun
        : null;
  const tone: ApplyToMachineTerminalView['tone'] =
    run.status === 'failed' || run.status === 'stale_source' || run.counts.failed > 0
      ? 'error'
      : run.status === 'complete'
        ? 'success'
        : 'neutral';
  return {
    role: tone === 'error' ? 'alert' : 'status',
    tone,
    header,
    message,
    countsLine: describeApplyToMachineRunCounts(run),
  };
}

export function describeStopConfirmBody(run: ApplyToMachineRun): string {
  const first =
    run.counts.changed > 0
      ? 'Chatrooms that already changed stay changed.'
      : 'No chatroom has changed yet.';
  if (run.counts.pending <= 0) return first;
  return `${first} ${plural(run.counts.pending, 'chatroom', 'chatrooms')} will not be changed.`;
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

export interface ApplyToMachineTargetRow {
  chatroomId: string;
  displayName: string;
  label: string;
  labelClassName: string;
  reason?: string;
  reasonClassName?: string;
  failedRoles: readonly { role: string; reason: string }[];
}

// fallow-ignore-next-line complexity
export function describeApplyToMachineTargetRow(
  job: ApplyToMachineTargetJob
): ApplyToMachineTargetRow {
  if (job.status === 'pending' || job.outcome === undefined) {
    return {
      chatroomId: job.chatroomId,
      displayName: job.displayName,
      label: APPLY_TO_MACHINE_COPY.notAppliedLabel,
      labelClassName: 'text-chatroom-text-muted',
      failedRoles: [],
    };
  }
  return {
    chatroomId: job.chatroomId,
    displayName: job.displayName,
    label: OUTCOME_LABEL[job.outcome],
    labelClassName: OUTCOME_CLASS[job.outcome],
    ...(job.reason === undefined
      ? {}
      : {
          reason: job.reason,
          reasonClassName:
            job.outcome === 'failed'
              ? 'text-chatroom-status-error'
              : 'text-chatroom-status-warning',
        }),
    failedRoles: job.failedRoles ?? [],
  };
}

/**
 * UI-facing types for apply-to-machine.
 *
 * These mirror the return shapes of `api.applyToMachine.getApplyToMachinePlan`
 * and `api.applyToMachine.applyToMachine`. The UI reads targets, counts, and
 * outcomes only; it never recomputes them.
 */

import type { Id } from '@workspace/backend/convex/_generated/dataModel';

export type ApplyToMachineUnavailableCode = 'no_team' | 'no_workspace' | 'machine_not_owned';

export type ApplyToMachinePlanTargetKind = 'team_switch' | 'update' | 'unchanged' | 'skipped';

export interface ApplyToMachinePlanTarget {
  chatroomId: Id<'chatroom_rooms'>;
  /** Custom chatroom name, else the existing default label. */
  displayName: string;
  kind: ApplyToMachinePlanTargetKind;
  /** Backend reason text for a skipped target; rendered verbatim. */
  reason?: string;
}

export interface ApplyToMachinePlanCounts {
  teamSwitched: number;
  agentSettingsUpdated: number;
  alreadyMatching: number;
  skipped: number;
  /** Running agents that stop, across the chatrooms whose team switches. */
  runningAgentsToStop: number;
  /** Running agents that restart, across same-team chatrooms whose settings change. */
  runningAgentsToRestart: number;
}

export interface ApplyToMachinePlan {
  source: {
    teamStructureId: string;
    teamName: string;
    /** The source workspace label, for example host-a:/repo. */
    workspaceLabel: string;
    /** False when the source chatroom has no saved role snapshots. */
    hasSavedSettings: boolean;
  };
  targets: readonly ApplyToMachinePlanTarget[];
  counts: ApplyToMachinePlanCounts;
  /** Opaque plan token the apply mutation re-checks. */
  token: string;
  unavailable: { code: ApplyToMachineUnavailableCode; message: string } | null;
}

export type ApplyToMachineTargetOutcome =
  'team_switched' | 'updated' | 'restarted' | 'saved' | 'failed' | 'skipped' | 'unchanged';

export interface ApplyToMachineTargetResult {
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  outcome: ApplyToMachineTargetOutcome;
  /** Backend reason for a skipped target; rendered verbatim. */
  reason?: string;
  /** Failed roles with backend reason text; rendered verbatim. */
  failedRoles?: readonly { role: string; reason: string }[];
}

export type ApplyToMachineResult =
  | { outcome: 'complete'; targets: readonly ApplyToMachineTargetResult[] }
  | { outcome: 'stale_source' };

export interface ApplyToMachineTarget {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
}

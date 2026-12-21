/**
 * Shared types for the apply-to-machine feature.
 *
 * Read the shapes straight from the generated API; do not restate them. The UI
 * reads targets, counts, and outcomes only; it never recomputes them.
 */

import type { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';

export type ApplyToMachinePlan = FunctionReturnType<
  typeof api.applyToMachine.getApplyToMachinePlan
>;
export type ApplyToMachinePlanTarget = ApplyToMachinePlan['targets'][number];
export type ApplyToMachinePlanCounts = ApplyToMachinePlan['counts'];
export type ApplyToMachineUnavailableCode = NonNullable<ApplyToMachinePlan['unavailable']>['code'];

export type ApplyToMachineResult = FunctionReturnType<typeof api.applyToMachine.applyToMachine>;
export type ApplyToMachineTargetResult = Extract<
  ApplyToMachineResult,
  { outcome: 'complete' }
>['targets'][number];
export type ApplyToMachineTargetOutcome = ApplyToMachineTargetResult['outcome'];

/** The scope the picker and dialog act on: the current chatroom and its active workspace. */
export interface ApplyToMachineTarget {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
}

/**
 * Shared types for the apply-to-machine feature.
 *
 * Read the shapes straight from the generated API; do not restate them. The UI
 * reads targets, counts, and outcomes only; it never recomputes them.
 */

import type { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';

export type ApplyToMachineRun = NonNullable<
  FunctionReturnType<typeof api.applyToMachine.getCurrentRun>
>;
// fallow-ignore-next-line unused-type
export type ApplyToMachineRunStatus = ApplyToMachineRun['status'];
// fallow-ignore-next-line unused-type
export type ApplyToMachineRunCounts = ApplyToMachineRun['counts'];
export type ApplyToMachineUnavailable = Extract<
  FunctionReturnType<typeof api.applyToMachine.start>,
  { outcome: 'unavailable' }
>['unavailable'];
export type ApplyToMachineUnavailableCode = ApplyToMachineUnavailable['code'];
export type ApplyToMachineStartResult = FunctionReturnType<typeof api.applyToMachine.start>;
export type ApplyToMachineCancelResult = FunctionReturnType<typeof api.applyToMachine.cancel>;
export type ApplyToMachineDismissResult = FunctionReturnType<typeof api.applyToMachine.dismiss>;
export type ApplyToMachineTargetPage = FunctionReturnType<typeof api.applyToMachine.listTargets>;
export type ApplyToMachineTargetJob = ApplyToMachineTargetPage['page'][number];
export type ApplyToMachineTargetOutcome = NonNullable<ApplyToMachineTargetJob['outcome']>;

/** The scope the picker and dialog act on: the current chatroom and its active workspace. */
export interface ApplyToMachineTarget {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
}

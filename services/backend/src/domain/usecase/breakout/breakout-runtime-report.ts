/**
 * Daemon runtime reports for a breakout room (progress, running, stopped, failed).
 *
 * A report is accepted only when its machine owns the room, it is for this room's machine, the
 * room is not retired, and its generation is not older than the stored one. Generations only move
 * forward, so a late report from a superseded container can never overwrite the current
 * lifecycle.
 */
import { ConvexError } from 'convex/values';

import type { BreakoutProvisioningStep } from './breakout-read-model';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

export type BreakoutRuntimeReport =
  | { kind: 'progress'; step: BreakoutProvisioningStep }
  | { kind: 'running'; workingDir: string; imageRef: string }
  | { kind: 'stopped' }
  | { kind: 'failed'; code: string; message: string };

export type WriteBreakoutRuntimeReportResult =
  | { ignored: false }
  | { ignored: true; reason: 'retired' | 'stale_generation' | 'not_found' | 'wrong_machine' };

// fallow-ignore-next-line complexity
export async function writeBreakoutRuntimeReport(
  ctx: MutationCtx,
  input: {
    /** Owner the machine session acts for; a room may only be reported on by its own owner. */
    ownerId: Id<'users'>;
    machineId: string;
    chatroomId: Id<'chatroom_rooms'>;
    generation: number;
    report: BreakoutRuntimeReport;
    now: number;
  }
): Promise<WriteBreakoutRuntimeReportResult> {
  const row = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (!row) return { ignored: true, reason: 'not_found' };
  // Defence in depth over `requireMachineOwner`: a re-authorised machine must not report on the
  // previous owner's room.
  if (row.ownerId !== input.ownerId) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.ACCESS_DENIED,
      message: 'Access denied: this breakout room belongs to another user.',
    });
  }
  if (row.machineId !== input.machineId) return { ignored: true, reason: 'wrong_machine' };

  if (row.lifecycle === 'retired' || row.isActive === false) {
    // A container that stops after retire is still a fact worth recording, but nothing else is.
    if (input.report.kind === 'stopped') {
      await ctx.db.patch('chatroom_breakoutRooms', row._id, { lifecycleUpdatedAt: input.now });
    }
    return { ignored: true, reason: 'retired' };
  }
  if (input.generation < row.runtimeGeneration) {
    return { ignored: true, reason: 'stale_generation' };
  }

  const report = input.report;
  switch (report.kind) {
    case 'progress':
      await ctx.db.patch('chatroom_breakoutRooms', row._id, {
        lifecycle: 'provisioning',
        provisioningStep: report.step,
        runtimeGeneration: input.generation,
        lifecycleUpdatedAt: input.now,
      });
      break;
    case 'running': {
      const workspaceId = await ensureBreakoutWorkspace(ctx, {
        row,
        workingDir: report.workingDir,
        now: input.now,
      });
      await ctx.db.patch('chatroom_breakoutRooms', row._id, {
        lifecycle: 'running',
        provisioningStep: undefined,
        lifecycleError: undefined,
        workingDir: report.workingDir,
        imageRef: report.imageRef,
        workspaceId,
        runtimeGeneration: input.generation,
        lifecycleUpdatedAt: input.now,
      });
      break;
    }
    case 'stopped':
      await ctx.db.patch('chatroom_breakoutRooms', row._id, {
        lifecycle: 'stopped',
        lifecycleUpdatedAt: input.now,
      });
      break;
    case 'failed':
      await ctx.db.patch('chatroom_breakoutRooms', row._id, {
        lifecycle: 'failed',
        lifecycleError: { code: report.code, message: report.message, occurredAt: input.now },
        lifecycleUpdatedAt: input.now,
      });
      break;
  }
  return { ignored: false };
}

/**
 * Create the room's `scope: 'breakout'` workspace on the first running report, then point the
 * room's primary workspace at it. Reuses `row.workspaceId` when it is already set, so repeated
 * running reports never duplicate the workspace.
 */
async function ensureBreakoutWorkspace(
  ctx: MutationCtx,
  input: { row: Doc<'chatroom_breakoutRooms'>; workingDir: string; now: number }
): Promise<Id<'chatroom_workspaces'>> {
  const workspaceId =
    input.row.workspaceId ??
    (await insertBreakoutWorkspace(ctx, {
      row: input.row,
      workingDir: input.workingDir,
      now: input.now,
    }));
  await pointPrimaryWorkspaceAt(ctx, {
    chatroomId: input.row.chatroomId,
    workspaceId,
    now: input.now,
  });
  return workspaceId;
}

async function insertBreakoutWorkspace(
  ctx: MutationCtx,
  input: { row: Doc<'chatroom_breakoutRooms'>; workingDir: string; now: number }
): Promise<Id<'chatroom_workspaces'>> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.row.machineId))
    .first();
  return await ctx.db.insert('chatroom_workspaces', {
    chatroomId: input.row.chatroomId,
    machineId: input.row.machineId,
    workingDir: input.workingDir,
    hostname: machine?.hostname ?? 'unknown',
    registeredAt: input.now,
    registeredBy: 'breakout-runtime',
    scope: 'breakout',
  });
}

async function pointPrimaryWorkspaceAt(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; workspaceId: Id<'chatroom_workspaces'>; now: number }
): Promise<void> {
  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (!primary) {
    await ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId: input.chatroomId,
      workspaceId: input.workspaceId,
      updatedAt: input.now,
    });
  } else if (primary.workspaceId !== input.workspaceId) {
    await ctx.db.patch('chatroom_primaryWorkspaces', primary._id, {
      workspaceId: input.workspaceId,
      updatedAt: input.now,
    });
  }
}

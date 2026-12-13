import { normalizeChatroomRole } from '@workspace/shared/domain/chatroom-role';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Doc, Id } from './_generated/dataModel';
import { mutation } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { requireSession } from './auth/session';
import {
  ephemeralCleanupStateValidator,
  isMainChatroom,
  type EphemeralCleanupState,
} from '../src/domain/entities/chatroom';
import {
  EPHEMERAL_START_RUN_DEADLINE_MS,
  initialSteps,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
  type EphemeralCredentialWarning,
  type EphemeralStartError,
  type EphemeralStartStepId,
} from '../src/domain/entities/ephemeral-start';
import {
  deliverySnapshotRow,
  systemSnapshotRow,
  templateSnapshotRow,
  type PromptSnapshotRow,
} from '../src/domain/entities/prompt-record';
import { deleteMachineProjectionRows } from '../src/domain/usecase/machine/machine-projections';
import {
  inheritedTeamRoomFields,
  resolveInheritedTeamAssignment,
  resolveActiveTeam,
  upsertActiveTeamStructure,
} from '../src/domain/usecase/team/active-team-structure';

/** Fail closed unless the deployment opted into e2e seeding. */
function assertE2eSeedingEnabled(): void {
  if (process.env.E2E_SEEDING_ENABLED !== 'true') {
    throw new ConvexError({
      code: 'FORBIDDEN',
      message:
        'E2E seeding is disabled. Run: cd services/backend && npx convex env set E2E_SEEDING_ENABLED true',
    });
  }
}

/**
 * E2E-only seeding mutation — dev tooling, not a real feature.
 *
 * Deliberately outside `convex/system/` because `promoteSessionToSystemAdmin`
 * bootstraps the first system admin for e2e tests and must NOT require
 * `system_admin:access` (env-gated via E2E_SEEDING_ENABLED instead).
 * Consumer: apps/webapp/tests/e2e/support/convex-client.ts
 *
 * Promotes the user bound to the given session to `system_admin` so e2e
 * specs can exercise the admin UI. Gated by E2E_SEEDING_ENABLED (must be "true").
 * When the gate is off, the mutation throws FORBIDDEN.
 */
export const promoteSessionToSystemAdmin = mutation({
  args: { ...SessionIdArg },
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();

    const session = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', args.sessionId))
      .first();

    if (!session?.userId) {
      throw new ConvexError({ code: 'NOT_FOUND', message: 'Session has no user' });
    }

    await ctx.db.patch('users', session.userId, {
      accessLevel: 'system_admin',
      roleNames: undefined,
    });

    return { success: true as const };
  },
});

interface SeedPromptRecordArgs {
  scenario: 'record' | 'delivery_only';
  systemText?: string | undefined;
  deliveryText?: string | undefined;
  templateText?: string | undefined;
}

/**
 * Writes the artifacts the requested scenario implies. `record` writes only the
 * artifacts whose text was supplied, so a spec can shape exactly which panes are
 * captured; `delivery_only` writes none and proves the not-captured state.
 */
// fallow-ignore-next-line complexity
async function seedPromptArtifacts(
  ctx: MutationCtx,
  input: {
    chatroom: Doc<'chatroom_rooms'>;
    message: Doc<'chatroom_messages'>;
    role: string;
    attemptId: string;
    deliveredAt: number;
    args: SeedPromptRecordArgs;
  }
): Promise<{ systemKey?: string; deliverySnapshotId?: Id<'chatroom_promptSnapshots'> }> {
  if (input.args.scenario !== 'record') return {};
  const { chatroom, message, role, attemptId, deliveredAt, args } = input;
  const write = (row: PromptSnapshotRow) => ctx.db.insert('chatroom_promptSnapshots', row);

  let systemKey: string | undefined;
  if (args.systemText !== undefined) {
    systemKey = crypto.randomUUID();
    await write(
      systemSnapshotRow({
        chatroomId: chatroom._id,
        role,
        key: systemKey,
        capturedAt: deliveredAt,
        body: { kind: 'dedicated_system', text: args.systemText },
      })
    );
  }

  let deliverySnapshotId: Id<'chatroom_promptSnapshots'> | undefined;
  if (args.deliveryText !== undefined) {
    deliverySnapshotId = await write(
      deliverySnapshotRow({
        chatroomId: chatroom._id,
        role,
        key: attemptId,
        capturedAt: deliveredAt,
        text: args.deliveryText,
      })
    );
  }

  if (args.templateText !== undefined && message.targetRole !== undefined) {
    const row = templateSnapshotRow({
      chatroomId: chatroom._id,
      key: message._id,
      capturedAt: deliveredAt,
      fromRole: message.senderRole,
      targetRole: message.targetRole,
      ...(chatroom.teamId !== undefined ? { teamId: chatroom.teamId } : {}),
      mode: 'code',
      text: args.templateText,
    });
    // Capture runs on every handoff, so the handoff that created this message already stored
    // a governing template under the same key. The seed owns the fixture: replace that row
    // instead of adding a second one (a read resolves the first row stored for the key).
    const existing = await ctx.db
      .query('chatroom_promptSnapshots')
      .withIndex('by_chatroom_kind_role_key', (q) =>
        q
          .eq('chatroomId', row.chatroomId)
          .eq('kind', 'template')
          .eq('role', row.role)
          .eq('key', row.key)
      )
      .first();
    if (existing) await ctx.db.replace('chatroom_promptSnapshots', existing._id, row);
    else await write(row);
  }

  return {
    ...(systemKey !== undefined ? { systemKey } : {}),
    ...(deliverySnapshotId !== undefined ? { deliverySnapshotId } : {}),
  };
}

/**
 * Seeds one confirmed delivery (and, for `record`, its captured artifacts) for an
 * existing message so browser specs can exercise the prompt record without a CLI
 * daemon. Gated by E2E_SEEDING_ENABLED (must be "true"); throws FORBIDDEN otherwise.
 * Consumer: apps/webapp/tests/e2e/support/**
 */
export const seedPromptRecord = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
    scenario: v.union(v.literal('record'), v.literal('delivery_only')),
    systemText: v.optional(v.string()),
    deliveryText: v.optional(v.string()),
    templateText: v.optional(v.string()),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const message = await ctx.db.get('chatroom_messages', args.messageId);
    if (!message || message.chatroomId !== chatroom._id) {
      throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Message is not in this chatroom' });
    }
    const taskId = message.taskId;
    if (taskId === undefined) {
      throw new ConvexError({
        code: 'INVALID_MESSAGE',
        message: 'Seed a message that already has a task link',
      });
    }
    const task = await ctx.db.get('chatroom_tasks', taskId);
    const role = normalizeChatroomRole(task?.assignedTo ?? message.targetRole ?? 'builder');
    const attemptId = crypto.randomUUID();
    const deliveredAt = Date.now();
    const artifacts = await seedPromptArtifacts(ctx, {
      chatroom,
      message,
      role,
      attemptId,
      deliveredAt,
      args,
    });

    const deliveryId = await ctx.db.insert('chatroom_promptDeliveries', {
      chatroomId: chatroom._id,
      messageId: message._id,
      taskId,
      role,
      deliveryKind: 'cli_get_next_task',
      attemptId,
      deliveredAt,
      ...(artifacts.systemKey !== undefined ? { systemKey: artifacts.systemKey } : {}),
      ...(artifacts.deliverySnapshotId !== undefined
        ? { deliverySnapshotId: artifacts.deliverySnapshotId }
        : {}),
    });
    return { deliveryId };
  },
});

interface SeedEphemeralMachineArgs {
  machineId: string;
  hostname: string;
  fleetImage: string;
  fleetCreatedAt: number;
  online: boolean;
  lastSeenAt?: number | undefined;
}

/**
 * Read the seeded machine row for one owner and deny a foreign owner, never
 * adopt it. A missing row returns `null`, so callers may insert it.
 */
async function readSeededMachineForOwner(
  ctx: MutationCtx,
  machineId: string,
  userId: Id<'users'>
): Promise<Doc<'chatroom_machines'> | null> {
  const existing = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  if (existing !== null && existing.userId !== userId) {
    throw new ConvexError({
      code: 'ACCESS_DENIED',
      message: 'This machineId belongs to another user',
    });
  }
  return existing;
}

/** Insert or patch the seeded row. A foreign owner is denied, never adopted. */
async function upsertSeededEphemeralMachine(
  ctx: MutationCtx,
  input: SeedEphemeralMachineArgs,
  userId: Id<'users'>
): Promise<void> {
  const existing = await readSeededMachineForOwner(ctx, input.machineId, userId);

  const fleet = {
    type: 'ephemeral' as const,
    hostname: input.hostname,
    fleetImage: input.fleetImage,
    fleetCreatedAt: input.fleetCreatedAt,
    // The transitional slice 2 projection still reads these fields. The card
    // package removes them from the projection and this seed can drop them then.
    fleetState: 'running' as const,
    fleetSyncedAt: Date.now(),
  };
  if (existing) {
    await ctx.db.patch('chatroom_machines', existing._id, fleet);
    return;
  }
  await ctx.db.insert('chatroom_machines', {
    machineId: input.machineId,
    userId,
    os: 'linux',
    registeredAt: Date.now(),
    ...fleet,
  });
}

/** Write the requested leg: online, or offline with an optional last-seen value. */
async function seedMachinePresence(
  ctx: MutationCtx,
  input: SeedEphemeralMachineArgs
): Promise<void> {
  if (input.online) {
    const now = Date.now();
    await ctx.db.insert('chatroom_machineStatus', {
      machineId: input.machineId,
      status: 'online',
      lastTransitionAt: now,
    });
    await ctx.db.insert('chatroom_machineLiveness', {
      machineId: input.machineId,
      lastSeenAt: now,
    });
    return;
  }
  if (input.lastSeenAt !== undefined) {
    await ctx.db.insert('chatroom_machineLiveness', {
      machineId: input.machineId,
      lastSeenAt: input.lastSeenAt,
    });
  }
}

/**
 * Seeds one ephemeral machine row for the Machines-card specs, so a Playwright
 * spec can exercise the card without a host fleet or a container. Gated by
 * E2E_SEEDING_ENABLED (must be "true"); throws FORBIDDEN otherwise.
 *
 * `online: true` writes a fresh status and liveness row. `online: false` removes
 * them, so the card reads offline; an optional `lastSeenAt` then gives it a
 * relative last-seen value. Consumer: the webapp package's Machines spec.
 */
export const seedEphemeralMachine = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    hostname: v.optional(v.string()),
    fleetImage: v.string(),
    fleetCreatedAt: v.number(),
    online: v.optional(v.boolean()),
    lastSeenAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();
    const auth = await requireSession(ctx, args.sessionId);
    const input: SeedEphemeralMachineArgs = {
      ...args,
      hostname: args.hostname ?? 'ephemeral-e2e',
      online: args.online ?? true,
    };

    await upsertSeededEphemeralMachine(ctx, input, auth.userId);
    // Reset the projections so the seed owns the status leg it asks for.
    await deleteMachineProjectionRows(ctx, args.machineId);
    await seedMachinePresence(ctx, input);

    return { machineId: args.machineId };
  },
});

// ─── Ephemeral chatroom surfaces ────────────────────────────────────────────

/** The eligibility outcomes the palette spec can seed. */
const seededEligibilityScenarioValidator = v.union(
  v.literal('eligible'),
  v.literal('workspace-missing'),
  v.literal('host-offline'),
  v.literal('host-unbound'),
  v.literal('docker-unknown'),
  v.literal('docker-unavailable')
);

/** The six setup phases the nested-row spec can seed. */
const seededEphemeralPhaseValidator = v.union(
  v.literal('preparing'),
  v.literal('starting'),
  v.literal('ready'),
  v.literal('failed'),
  v.literal('deleting'),
  v.literal('delete-failed')
);

export interface SeedEphemeralChatroomArgs {
  sessionId: string;
  parentChatroomId: Id<'chatroom_rooms'>;
  eligibility?:
    | 'eligible'
    | 'workspace-missing'
    | 'host-offline'
    | 'host-unbound'
    | 'docker-unknown'
    | 'docker-unavailable'
    | undefined;
  children?: SeedEphemeralChildSpec[] | undefined;
}

const seededAgentStatusValidator = v.union(
  v.literal('working'),
  v.literal('waiting'),
  v.literal('offline')
);

interface SeedEphemeralChildSpec {
  phase: 'preparing' | 'starting' | 'ready' | 'failed' | 'deleting' | 'delete-failed';
  name?: string | undefined;
  errorCategory?: EphemeralStartError | undefined;
  failedStep?: EphemeralStartStepId | undefined;
  deleteError?: string | undefined;
  credentialWarning?: EphemeralCredentialWarning | undefined;
  archived?: boolean | undefined;
  hasUnread?: boolean | undefined;
  cleanupState?: EphemeralCleanupState | undefined;
  agentStatus?: 'working' | 'waiting' | 'offline' | undefined;
}

/** Every machine id this seed invents starts with this prefix. */
const SEEDED_MACHINE_PREFIX = 'e2e-ephemeral-';

/** The facts one synthetic machine row carries. */
interface SeededMachineInput {
  userId: Id<'users'>;
  machineId: string;
  hostname: string;
  registeredAt: number;
}

/**
 * The ownership row for one synthetic machine. The seed writes the workspace
 * itself, so it must also satisfy the machine-ownership contract that every
 * machine-scoped query enforces. A repeated id reuses the row; a foreign owner
 * is denied, never adopted.
 */
async function registerSeededMachine(ctx: MutationCtx, input: SeededMachineInput): Promise<void> {
  const existing = await readSeededMachineForOwner(ctx, input.machineId, input.userId);
  if (existing !== null) return;
  await ctx.db.insert('chatroom_machines', {
    machineId: input.machineId,
    userId: input.userId,
    hostname: input.hostname,
    os: 'linux',
    registeredAt: input.registeredAt,
  });
}

/** True for a machine id this seed could have invented. */
function isSeededMachineId(machineId: string | undefined): machineId is string {
  return machineId !== undefined && machineId.startsWith(SEEDED_MACHINE_PREFIX);
}

/** Delete the ownership row this seed added for one machine id. */
async function deleteSeededMachine(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; machineId: string | undefined }
): Promise<void> {
  const { machineId } = input;
  if (!isSeededMachineId(machineId)) return;
  const existing = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  if (existing === null || existing.userId !== input.userId) return;
  await ctx.db.delete('chatroom_machines', existing._id);
}

/** Remove every seeded child of one parent, with its setup, request and machine. */
async function deleteSeededChildren(
  ctx: MutationCtx,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const children = await ctx.db
    .query('chatroom_rooms')
    .withIndex('by_parentChatroomId', (q) => q.eq('parentChatroomId', parentChatroomId))
    .collect();
  for (const child of children) {
    const setups = await ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', child._id))
      .collect();
    for (const setup of setups) {
      if (setup.startRequestId !== undefined) {
        await ctx.db.delete('chatroom_ephemeralStartRequests', setup.startRequestId);
      }
      await deleteSeededMachine(ctx, { userId: setup.userId, machineId: setup.machineId });
      await ctx.db.delete('chatroom_ephemeralSetups', setup._id);
    }
    await ctx.db.delete('chatroom_rooms', child._id);
  }
}

/** Clear the parent's workspace and host rows so each scenario owns its own answer. */
// fallow-ignore-next-line complexity
async function resetSeededEligibility(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; parentChatroomId: Id<'chatroom_rooms'> }
): Promise<void> {
  const workspaces = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.parentChatroomId))
    .collect();
  for (const workspace of workspaces) {
    const capabilities = await ctx.db
      .query('chatroom_machineCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', workspace.machineId))
      .collect();
    for (const capability of capabilities) {
      await ctx.db.delete('chatroom_machineCapabilities', capability._id);
    }
    await deleteSeededMachine(ctx, { userId: input.userId, machineId: workspace.machineId });
    await ctx.db.delete('chatroom_workspaces', workspace._id);
  }

  const primaries = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.parentChatroomId))
    .collect();
  for (const primary of primaries) {
    await ctx.db.delete('chatroom_primaryWorkspaces', primary._id);
  }

  const hosts = await ctx.db
    .query('chatroom_fleetHosts')
    .filter((q) => q.eq(q.field('userId'), input.userId))
    .collect();
  for (const host of hosts) {
    await ctx.db.delete('chatroom_fleetHosts', host._id);
  }
}

/** Write the workspace, presence and capability rows one scenario needs. */
// fallow-ignore-next-line complexity
async function seedEligibilityScenario(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    scenario: NonNullable<SeedEphemeralChatroomArgs['eligibility']>;
    now: number;
  }
): Promise<void> {
  const machineId = `e2e-ephemeral-source-${crypto.randomUUID()}`;
  if (input.scenario !== 'workspace-missing') {
    // The workspace names this machine, so the machine must exist and be owned.
    await registerSeededMachine(ctx, {
      userId: input.userId,
      machineId,
      hostname: 'e2e-ephemeral-host',
      registeredAt: input.now,
    });
    const workspaceId = await ctx.db.insert('chatroom_workspaces', {
      chatroomId: input.parentChatroomId,
      machineId,
      workingDir: '/tmp/e2e-ephemeral-workspace',
      hostname: 'e2e-ephemeral-host',
      registeredAt: input.now,
      registeredBy: 'e2e',
    });
    await ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId: input.parentChatroomId,
      workspaceId,
      updatedAt: input.now,
    });
  }

  if (input.scenario === 'workspace-missing' || input.scenario === 'host-offline') return;

  await ctx.db.insert('chatroom_fleetHosts', {
    userId: input.userId,
    fleetHostId: `e2e-fleet-${crypto.randomUUID()}`,
    hostName: 'e2e-fleet-host',
    servedMachineId: input.scenario === 'host-unbound' ? 'e2e-unbound-machine' : machineId,
    // A future timestamp keeps the seeded presence fresh for the whole spec;
    // no real host writes this row.
    lastSeenAt: input.now + 10 * 60_000,
    createdAt: input.now,
  });

  if (input.scenario === 'host-unbound' || input.scenario === 'docker-unknown') return;

  await ctx.db.insert('chatroom_machineCapabilities', {
    machineId,
    lastSeenAt: input.now,
    dockerAvailable: input.scenario === 'eligible',
    dockerCheckedAt: input.now,
    updatedAt: input.now,
  });
}

/** One child row with the facts that derive the requested phase. */
// fallow-ignore-next-line complexity
async function seedOneEphemeralChild(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    now: number;
    spec: NonNullable<SeedEphemeralChatroomArgs['children']>[number];
  }
): Promise<Id<'chatroom_rooms'>> {
  const { spec, now } = input;
  const machineId = `e2e-ephemeral-child-${crypto.randomUUID()}`;
  // The setup records this machine, so the machine must exist and be owned too.
  await registerSeededMachine(ctx, {
    userId: input.userId,
    machineId,
    hostname: 'e2e-ephemeral-host',
    registeredAt: now,
  });
  const inherited = await resolveInheritedTeamAssignment(ctx, input.parentChatroomId);
  const chatroomId = await ctx.db.insert('chatroom_rooms', {
    status: spec.archived ? 'completed' : 'active',
    ownerId: input.userId,
    type: 'ephemeral',
    parentChatroomId: input.parentChatroomId,
    name: spec.name ?? `Ephemeral ${spec.phase}`,
    lastActivityAt: now,
    ...inheritedTeamRoomFields(inherited),
  });
  await upsertActiveTeamStructure(ctx, {
    chatroomId,
    teamStructureId: inherited.teamStructureId,
    updatedBy: input.userId,
    now,
  });

  const needsRequest =
    spec.phase === 'preparing' ||
    spec.phase === 'starting' ||
    spec.phase === 'ready' ||
    spec.phase === 'failed';
  let startRequestId: Id<'chatroom_ephemeralStartRequests'> | undefined;
  if (needsRequest) {
    const status =
      spec.phase === 'preparing'
        ? 'queued'
        : spec.phase === 'starting'
          ? 'running'
          : spec.phase === 'ready'
            ? 'ready'
            : 'failed';
    startRequestId = await ctx.db.insert('chatroom_ephemeralStartRequests', {
      userId: input.userId,
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
      status,
      steps: initialSteps(),
      attemptCount: 1,
      hostId: 'e2e-seed-host',
      hostName: 'e2e-seed-host',
      queueDeadline: now + 5 * 60_000,
      createdAt: now,
      updatedAt: now,
      ...(spec.phase === 'ready'
        ? { machineId, completedAt: now }
        : spec.phase === 'failed'
          ? {
              errorCategory: spec.errorCategory ?? 'workspace-copy-failed',
              errorMessage: 'seeded failure',
              ...(spec.failedStep === undefined ? {} : { failedStep: spec.failedStep }),
            }
          : {}),
      ...(spec.phase === 'starting'
        ? {
            // A live claim holds both deadlines, so the sweep leaves it running.
            runDeadline: now + EPHEMERAL_START_RUN_DEADLINE_MS,
            leaseExpiresAt: now + EPHEMERAL_START_RUN_DEADLINE_MS,
          }
        : {}),
    });
  }

  const copyCompleted = spec.phase === 'starting' || spec.phase === 'ready';
  await ctx.db.insert('chatroom_ephemeralSetups', {
    chatroomId,
    parentChatroomId: input.parentChatroomId,
    userId: input.userId,
    idempotencyKey: `e2e-${crypto.randomUUID()}`,
    sourceMachineId: 'e2e-seed-source',
    sourceWorkingDir: '/tmp/e2e-seed-source',
    machineId,
    createdAt: now,
    updatedAt: now,
    ...(startRequestId === undefined ? {} : { startRequestId }),
    ...(copyCompleted ? { copyCompletedAt: now } : {}),
    ...(spec.credentialWarning === undefined ? {} : { credentialWarning: spec.credentialWarning }),
    ...(spec.archived ? { cleanupKind: 'archive' as const } : {}),
    ...(spec.phase === 'deleting' || spec.cleanupState === 'pending'
      ? {
          deleteState: 'requested' as const,
          deleteRequestedAt: now,
          deleteHostId: 'e2e-seed-host',
          deleteAttemptCount: 1,
        }
      : {}),
    ...(spec.phase === 'delete-failed' || spec.cleanupState === 'failed'
      ? {
          deleteState: 'failed' as const,
          deleteRequestedAt: now - 1_000,
          deleteAttemptCount: 3,
          deleteError: spec.deleteError ?? 'host-offline',
        }
      : {}),
  });
  await seedChildPresentation(ctx, { userId: input.userId, chatroomId, machineId, now, spec });
  return chatroomId;
}

/** Seed the facts read by the child status dot, controls and menu. */
async function seedChildPresentation(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    chatroomId: Id<'chatroom_rooms'>;
    machineId: string;
    now: number;
    spec: SeedEphemeralChildSpec;
  }
): Promise<void> {
  if (input.spec.hasUnread) {
    await ctx.db.insert('chatroom_unreadStatus', {
      chatroomId: input.chatroomId,
      userId: input.userId,
      hasUnread: true,
      hasUnreadHandoff: false,
    });
  }
  if (input.spec.agentStatus !== undefined) {
    const role = await getSeededChildRole(ctx, input.chatroomId);
    await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      machineId: input.machineId,
      role,
      roleKind: 'persistent',
      status: input.spec.agentStatus,
      lastSeenAt: input.now,
      projectedAt: input.now,
    });
  }
}

async function getSeededChildRole(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<string> {
  const team = await resolveActiveTeam(ctx, chatroomId);
  const role = team?.structure.roles[0]?.role;
  if (role === undefined) throw new Error('Seeded child has no team role');
  return role;
}

/** Replace one parent's seeded children, inserting in argument order. */
async function reseedChildren(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    now: number;
    children: NonNullable<SeedEphemeralChatroomArgs['children']>;
  }
): Promise<Id<'chatroom_rooms'>[]> {
  await deleteSeededChildren(ctx, input.parentChatroomId);
  // Insert sequentially so the newest-first read is deterministic.
  const ids: Id<'chatroom_rooms'>[] = [];
  for (const spec of input.children) {
    ids.push(
      await seedOneEphemeralChild(ctx, {
        userId: input.userId,
        parentChatroomId: input.parentChatroomId,
        now: input.now,
        spec,
      })
    );
  }
  return ids;
}

/**
 * Seeds the ephemeral-chatroom surfaces for the Playwright spec without a host
 * or Docker: one eligibility scenario on a main parent, and any children in the
 * six phases the nested row renders. Gated by E2E_SEEDING_ENABLED (must be
 * "true"); throws FORBIDDEN otherwise. Consumer: the webapp's ephemeral
 * chatroom surfaces spec.
 */
export const seedEphemeralChatroomSurfaces = mutation({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
    eligibility: v.optional(seededEligibilityScenarioValidator),
    children: v.optional(
      v.array(
        v.object({
          phase: seededEphemeralPhaseValidator,
          name: v.optional(v.string()),
          errorCategory: v.optional(ephemeralStartErrorValidator),
          failedStep: v.optional(ephemeralStartStepIdValidator),
          deleteError: v.optional(v.string()),
          credentialWarning: v.optional(ephemeralCredentialWarningValidator),
          archived: v.optional(v.boolean()),
          hasUnread: v.optional(v.boolean()),
          cleanupState: v.optional(ephemeralCleanupStateValidator),
          agentStatus: v.optional(seededAgentStatusValidator),
        })
      )
    ),
  },
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();
    const access = await requireChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    if (!isMainChatroom(access.chatroom)) {
      throw new ConvexError({
        code: 'INVALID_STATE',
        message: 'The parent must be a main chatroom',
      });
    }

    const now = Date.now();
    if (args.eligibility !== undefined) {
      await resetSeededEligibility(ctx, {
        userId: access.session.userId,
        parentChatroomId: args.parentChatroomId,
      });
      await seedEligibilityScenario(ctx, {
        userId: access.session.userId,
        parentChatroomId: args.parentChatroomId,
        scenario: args.eligibility,
        now,
      });
    }

    const childChatroomIds =
      args.children === undefined
        ? []
        : await reseedChildren(ctx, {
            userId: access.session.userId,
            parentChatroomId: args.parentChatroomId,
            now,
            children: args.children,
          });

    return { childChatroomIds };
  },
});

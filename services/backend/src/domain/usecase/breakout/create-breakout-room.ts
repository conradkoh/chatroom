/**
 * Breakout room creation: the single create gate and the create use case.
 *
 * `resolveBreakoutAvailability` is the one derivation of "can a breakout room be created or
 * restarted here, and if not, why". The availability query shows its `blockedReason`;
 * `assertBreakoutAvailable` refuses with the matching error code from the same value. The UI's
 * blocked reason and the thrown error therefore cannot disagree, and the messages live in one place.
 */
import { ConvexError } from 'convex/values';

import { assertDeployableBacklogItem, claimBacklogItem, readBreakoutClaim } from './backlog-claim';
import { loadBreakoutMachineView } from './breakout-read-model';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  BREAKOUT_ACTIVE_CAP_PER_PARENT,
  BREAKOUT_CREDENTIAL_COMMANDS,
  BREAKOUT_RUNNING_CAP_PER_MACHINE,
  type BreakoutDockerState,
  type BreakoutProvider,
  type BreakoutProviderCredential,
  breakoutContainerName,
} from '../../entities/breakout-room';
import { DEFAULT_TEAM_PRESET_ID, getTeamStructure } from '../../entities/team-presets';
import { insertChatroomWithTeam } from '../chatroom/create-chatroom';
import { sendAutomatedUserMessage } from '../chatroom/send-automated-user-message';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';
import { getActiveTeamStructure } from '../team/active-team-structure';

type DbCtx = QueryCtx | MutationCtx;

export type BreakoutAvailabilityBlockedReason =
  | 'parent_no_primary_workspace'
  | 'parent_archived'
  | 'machine_offline'
  | 'docker_not_installed'
  | 'docker_engine_down'
  | 'docker_unknown'
  | 'no_breakout_credential'
  | 'running_cap_reached'
  | 'active_cap_reached';

export interface BreakoutAvailability {
  parentChatroomId: Id<'chatroom_rooms'>;
  machineId: string | null;
  machineName: string | null;
  dockerState: BreakoutDockerState;
  dockerOperatingSystem?: string;
  credentials: Record<BreakoutProvider, BreakoutProviderCredential>;
  machineOnline: boolean;
  runningCount: number;
  runningCap: number;
  runningRoomNames: string[];
  activeCount: number;
  activeCap: number;
  canCreate: boolean;
  blockedReason?: BreakoutAvailabilityBlockedReason;
  credentialCommands: Record<BreakoutProvider, string>;
}

function noCredentials(): Record<BreakoutProvider, BreakoutProviderCredential> {
  return { anthropic: { configured: false }, opencode: { configured: false } };
}

const DEFAULT_BREAKOUT_ROOM_NAME = 'Breakout room';
const MAX_BREAKOUT_ROOM_NAME_LENGTH = 100;

/** The single create gate: the availability query and create/restart refusals both read this. */
// fallow-ignore-next-line complexity
export async function resolveBreakoutAvailability(
  ctx: DbCtx,
  input: { parentChatroomId: Id<'chatroom_rooms'>; ownerId: Id<'users'> }
): Promise<BreakoutAvailability> {
  const parent = await ctx.db.get('chatroom_rooms', input.parentChatroomId);
  if (!parent || parent.ownerId !== input.ownerId) {
    throw breakoutError(BACKEND_ERROR_CODES.CHATROOM_NOT_FOUND, 'Chatroom not found');
  }

  const activeCount = (
    await ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_parent_active', (q) =>
        q.eq('parentChatroomId', input.parentChatroomId).eq('isActive', true)
      )
      .take(BREAKOUT_ACTIVE_CAP_PER_PARENT + 1)
  ).length;

  const base = {
    parentChatroomId: input.parentChatroomId,
    activeCount,
    activeCap: BREAKOUT_ACTIVE_CAP_PER_PARENT,
    runningCap: BREAKOUT_RUNNING_CAP_PER_MACHINE,
    credentialCommands: BREAKOUT_CREDENTIAL_COMMANDS,
  } as const;

  const seed = await loadSeedWorkspace(ctx, input.parentChatroomId);
  if (!seed) {
    return {
      ...base,
      machineId: null,
      machineName: null,
      dockerState: 'unknown',
      credentials: noCredentials(),
      machineOnline: false,
      runningCount: 0,
      runningRoomNames: [],
      canCreate: false,
      blockedReason: parent.status !== 'active' ? 'parent_archived' : 'parent_no_primary_workspace',
    };
  }

  const machine = await loadBreakoutMachineView(ctx, seed.machineId);
  const capability = await ctx.db
    .query('chatroom_machineBreakoutCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', seed.machineId))
    .first();
  const dockerState: BreakoutDockerState = capability?.docker.state ?? 'unknown';
  const dockerOperatingSystem = capability?.docker.operatingSystem;
  const credentials = {
    anthropic: capability?.claudeCredential ?? { configured: false },
    opencode: capability?.opencodeCredential ?? { configured: false },
  };
  const runningRoomNames = await listRunningRoomNamesOnMachine(ctx, seed.machineId);

  const blockedReason = firstBlockedReason({
    parentActive: parent.status === 'active',
    machineOnline: machine.machineOnline,
    dockerState,
    hasBreakoutCredential: credentials.anthropic.configured || credentials.opencode.configured,
    runningCount: runningRoomNames.length,
    activeCount,
  });

  return {
    ...base,
    machineId: seed.machineId,
    machineName: machine.machineName,
    dockerState,
    ...(dockerOperatingSystem ? { dockerOperatingSystem } : {}),
    credentials,
    machineOnline: machine.machineOnline,
    runningCount: runningRoomNames.length,
    runningRoomNames,
    canCreate: blockedReason === undefined,
    ...(blockedReason ? { blockedReason } : {}),
  };
}

/** Ordered like the refusals: parent, machine, docker, credential, then the two caps. */
// fallow-ignore-next-line complexity
function firstBlockedReason(state: {
  parentActive: boolean;
  machineOnline: boolean;
  dockerState: BreakoutDockerState;
  hasBreakoutCredential: boolean;
  runningCount: number;
  activeCount: number;
}): BreakoutAvailabilityBlockedReason | undefined {
  if (!state.parentActive) return 'parent_archived';
  if (!state.machineOnline) return 'machine_offline';
  if (state.dockerState === 'not_installed') return 'docker_not_installed';
  if (state.dockerState === 'engine_down') return 'docker_engine_down';
  if (state.dockerState === 'unknown') return 'docker_unknown';
  if (!state.hasBreakoutCredential) return 'no_breakout_credential';
  if (state.runningCount >= BREAKOUT_RUNNING_CAP_PER_MACHINE) return 'running_cap_reached';
  if (state.activeCount >= BREAKOUT_ACTIVE_CAP_PER_PARENT) return 'active_cap_reached';
  return undefined;
}

/** The parent's primary workspace, when it is still active. Null means no seed machine. */
async function loadSeedWorkspace(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<{ workspaceId: Id<'chatroom_workspaces'>; machineId: string } | null> {
  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', parentChatroomId))
    .first();
  if (!primary) return null;
  const workspace = await ctx.db.get('chatroom_workspaces', primary.workspaceId);
  if (!workspace || workspace.removedAt !== undefined) return null;
  return { workspaceId: workspace._id, machineId: workspace.machineId };
}

/** Names of rooms in `provisioning` or `running`, plus one row to detect an exceeded cap. */
// fallow-ignore-next-line complexity
async function listRunningRoomNamesOnMachine(ctx: DbCtx, machineId: string): Promise<string[]> {
  const names: string[] = [];
  for (const lifecycle of ['provisioning', 'running'] as const) {
    const rows = await ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_machine_lifecycle', (q) =>
        q.eq('machineId', machineId).eq('lifecycle', lifecycle)
      )
      .take(BREAKOUT_RUNNING_CAP_PER_MACHINE + 1);
    for (const row of rows) {
      const room = await ctx.db.get('chatroom_rooms', row.chatroomId);
      names.push(room?.name ?? DEFAULT_BREAKOUT_ROOM_NAME);
    }
  }
  return names;
}

export interface BreakoutGateOptions {
  /**
   * `create` adds a room, so the active cap applies. `restart` re-provisions a room that is
   * already active and counted, so that cap does not apply to it.
   */
  intent: 'create' | 'restart';
  /**
   * Must be the seed machine when given. A create names it explicitly; a restart passes the
   * room's own machine, because its clone and container cannot move.
   */
  requestedMachineId?: string | undefined;
  /** The restarted room is itself provisioning, so its count already includes it. */
  selfCountedAsRunning?: boolean | undefined;
}

/**
 * Refuse with the code that matches the availability `blockedReason`. Shared by create and
 * restart so both give the same refusal for the same state.
 */
// fallow-ignore-next-line complexity
export function assertBreakoutAvailable(
  availability: BreakoutAvailability,
  options: BreakoutGateOptions
): void {
  const reason = availability.blockedReason;
  const requestedMachineId = options.requestedMachineId;
  if (reason === 'parent_archived') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_PARENT_ARCHIVED,
      'The parent chatroom is archived; breakout rooms cannot be created or restarted. Existing rooms stay readable.'
    );
  }
  if (reason === 'parent_no_primary_workspace') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE,
      'Select a primary workspace for this chatroom before creating a breakout room.'
    );
  }
  if (requestedMachineId !== undefined && requestedMachineId !== availability.machineId) {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_MACHINE_NOT_SEED_MACHINE,
      'A breakout room runs on the primary workspace machine of its parent chatroom.'
    );
  }
  if (reason === 'machine_offline') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_MACHINE_OFFLINE,
      `Machine ${availability.machineId ?? 'unknown'} is offline.`
    );
  }
  if (
    reason === 'docker_not_installed' ||
    reason === 'docker_engine_down' ||
    reason === 'docker_unknown'
  ) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BREAKOUT_DOCKER_NOT_READY,
      message: `Docker is not ready on this machine (state: ${availability.dockerState}).`,
      fields: [availability.dockerState],
    });
  }
  if (reason === 'no_breakout_credential') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_HARNESS_CREDENTIAL_MISSING,
      `No breakout credential is stored on this machine. Run one of: ${availability.credentialCommands.anthropic} | ${availability.credentialCommands.opencode}`
    );
  }
  if (
    reason === 'running_cap_reached' &&
    !(options.selfCountedAsRunning && availability.runningCount - 1 < availability.runningCap)
  ) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BREAKOUT_RUNNING_CAP_REACHED,
      message: `A machine can run at most ${BREAKOUT_RUNNING_CAP_PER_MACHINE} breakout rooms at once. Running: ${availability.runningRoomNames.join(', ')}.`,
      fields: availability.runningRoomNames,
    });
  }
  if (reason === 'active_cap_reached' && options.intent === 'create') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_ACTIVE_CAP_REACHED,
      `A chatroom can have at most ${BREAKOUT_ACTIVE_CAP_PER_PARENT} active breakout rooms. Retire one to create another.`
    );
  }
}

export interface CreateBreakoutRoomInput {
  userId: Id<'users'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  clientRequestId: string;
  name?: string | undefined;
  teamStructureId?: string | undefined;
  machineId?: string | undefined;
  /** Deploy: the parent backlog item this room is created for. Claims it in the same transaction. */
  backlogItemId?: Id<'chatroom_backlog'> | undefined;
}

// Refusal order is binding: dedupe -> parent -> backlog item -> availability gate -> room insert.
// fallow-ignore-next-line complexity
export async function createBreakoutRoom(
  ctx: MutationCtx,
  input: CreateBreakoutRoomInput
): Promise<{ chatroomId: Id<'chatroom_rooms'>; created: boolean }> {
  const { clientRequestId, name } = parseCreateInput(input);

  // 1. A duplicate click returns the room it already made, before any gate can refuse it. For a
  // deploy the retry must name the item that room holds; any other item is refused, unwritten.
  const existing = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_parent_clientRequestId', (q) =>
      q.eq('parentChatroomId', input.parentChatroomId).eq('clientRequestId', clientRequestId)
    )
    .first();
  if (existing) {
    if (input.backlogItemId) {
      const claimed = await ctx.db.get('chatroom_backlog', input.backlogItemId);
      const claim = claimed ? readBreakoutClaim(claimed) : null;
      if (claim?.chatroomId !== existing.chatroomId) {
        throw breakoutError(
          BACKEND_ERROR_CODES.VALIDATION_ERROR,
          'This clientRequestId already created a room for a different backlog item.'
        );
      }
    }
    return { chatroomId: existing.chatroomId, created: false };
  }

  // 2. Parent shape and owner.
  await assertCreatableParent(ctx, input);

  // 3. Deploy precondition, before the availability gate so a stale item never reports Docker.
  const seedItem = input.backlogItemId
    ? await assertDeployableBacklogItem(ctx, {
        backlogItemId: input.backlogItemId,
        parentChatroomId: input.parentChatroomId,
      })
    : null;

  // 4. Availability gate.
  const availability = await resolveBreakoutAvailability(ctx, {
    parentChatroomId: input.parentChatroomId,
    ownerId: input.userId,
  });
  assertBreakoutAvailable(availability, {
    intent: 'create',
    requestedMachineId: input.machineId,
  });
  const seed = await loadSeedWorkspace(ctx, input.parentChatroomId);
  if (!seed || availability.machineId === null) {
    // Unreachable after the gate above; kept so the write path never guesses a workspace.
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE,
      'Select a primary workspace for this chatroom before creating a breakout room.'
    );
  }

  // 5. Room selection and insert.
  const parentTeam = await getActiveTeamStructure(ctx, input.parentChatroomId);
  const structure = getTeamStructure({
    teamId: input.teamStructureId ?? parentTeam?.teamStructureId ?? DEFAULT_TEAM_PRESET_ID,
  });
  const chatroomId = await insertChatroomWithTeam(ctx, {
    ownerId: input.userId,
    teamStructureId: structure.teamStructureId,
    name: name && name.length > 0 ? name : `Breakout ${availability.activeCount + 1}`,
    breakoutParentId: input.parentChatroomId,
  });

  // 6. Claim, then the item's content as the room's first user message.
  if (seedItem) {
    await claimAndSeedRoom(ctx, { item: seedItem, chatroomId, userId: input.userId });
  }

  // 7. Lifecycle row, attention row and the ensure command.
  await writeNewRoomRows(ctx, {
    chatroomId,
    parentChatroomId: input.parentChatroomId,
    userId: input.userId,
    machineId: availability.machineId,
    clientRequestId,
    seedWorkspaceId: seed.workspaceId,
  });
  return { chatroomId, created: true };
}

/** Trims and checks the create input before any read or write. */
// fallow-ignore-next-line complexity
function parseCreateInput(input: CreateBreakoutRoomInput): {
  clientRequestId: string;
  name?: string;
} {
  const clientRequestId = input.clientRequestId.trim();
  if (clientRequestId.length === 0) {
    throw breakoutError(BACKEND_ERROR_CODES.VALIDATION_ERROR, 'clientRequestId is required');
  }
  const name = input.name?.trim();
  if (name !== undefined && name.length > MAX_BREAKOUT_ROOM_NAME_LENGTH) {
    throw breakoutError(
      BACKEND_ERROR_CODES.VALIDATION_ERROR,
      `Breakout room names are at most ${MAX_BREAKOUT_ROOM_NAME_LENGTH} characters.`
    );
  }
  return name === undefined ? { clientRequestId } : { clientRequestId, name };
}

/** The parent must exist, belong to the caller, be a main room, and be active. */
// fallow-ignore-next-line complexity
async function assertCreatableParent(
  ctx: MutationCtx,
  input: CreateBreakoutRoomInput
): Promise<void> {
  const parent = await ctx.db.get('chatroom_rooms', input.parentChatroomId);
  if (!parent || parent.ownerId !== input.userId) {
    throw breakoutError(BACKEND_ERROR_CODES.CHATROOM_NOT_FOUND, 'Chatroom not found');
  }
  if (parent.breakoutParentId !== undefined) {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_NESTED_NOT_ALLOWED,
      'A breakout room cannot be created inside another breakout room.'
    );
  }
  if (parent.status !== 'active') {
    throw breakoutError(
      BACKEND_ERROR_CODES.BREAKOUT_PARENT_ARCHIVED,
      'The parent chatroom is archived; breakout rooms cannot be created.'
    );
  }
}

/** The seed failure's own refusal. The new room is active on this path, so
 * `chatroom_not_active` is a defensive branch, but it must not read as "empty content". */
// fallow-ignore-next-line unused-export
export function seedMessageRefusal(
  reason: 'chatroom_not_active' | 'empty_content'
): ConvexError<BackendError> {
  if (reason === 'chatroom_not_active') {
    return new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.CHATROOM_NOT_ACTIVE,
      message:
        'The new room is not active, so the backlog item could not be sent as its first message.',
    });
  }
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.CONTENT_EMPTY,
    message: 'The backlog item is empty and cannot seed a room.',
  });
}

/**
 * Deploy: claims the item and writes its content as the room's first user message. It runs in the
 * create mutation, so a refusal here also rolls back the room insert.
 */
async function claimAndSeedRoom(
  ctx: MutationCtx,
  input: { item: Doc<'chatroom_backlog'>; chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }
): Promise<void> {
  await claimBacklogItem(ctx, { item: input.item, chatroomId: input.chatroomId, now: Date.now() });
  const sent = await sendAutomatedUserMessage(ctx, {
    chatroomId: input.chatroomId,
    content: input.item.content,
    userId: input.userId,
    startInNewSession: undefined,
    attachedBacklogItemIds: [input.item._id],
  });
  // A seeded room without its first message would break the deploy contract.
  if (!sent.ok) throw seedMessageRefusal(sent.reason);
}

/** The lifecycle row, attention row and first ensure command for a new room. */
async function writeNewRoomRows(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    userId: Id<'users'>;
    machineId: string;
    clientRequestId: string;
    seedWorkspaceId: Id<'chatroom_workspaces'>;
  }
): Promise<void> {
  const now = Date.now();
  await ctx.db.insert('chatroom_breakoutRooms', {
    chatroomId: input.chatroomId,
    parentChatroomId: input.parentChatroomId,
    ownerId: input.userId,
    machineId: input.machineId,
    clientRequestId: input.clientRequestId,
    seedWorkspaceId: input.seedWorkspaceId,
    containerName: breakoutContainerName(input.chatroomId),
    lifecycle: 'provisioning',
    isActive: true,
    runtimeGeneration: 1,
    createdAt: now,
    lifecycleUpdatedAt: now,
  });
  await ctx.db.insert('chatroom_breakoutAttention', {
    chatroomId: input.chatroomId,
    parentChatroomId: input.parentChatroomId,
    isActive: true,
  });
  await enqueueMachineCommand(ctx, {
    machineId: input.machineId,
    now,
    command: {
      type: 'daemon.breakoutEnsure',
      breakoutChatroomId: input.chatroomId,
      generation: 1,
    },
  });
}

function breakoutError(code: BackendError['code'], message: string): ConvexError<BackendError> {
  return new ConvexError<BackendError>({ code, message });
}

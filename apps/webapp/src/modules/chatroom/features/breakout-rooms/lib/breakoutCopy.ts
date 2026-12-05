// fallow-ignore-file unused-export
// `cannotSendCopy` and `featureNoticeCopy` are consumed by the room composer and feature notices.
// The breakout setup panel, room header and parent list consume the shared lifecycle copy.
/**
 * Every user-facing string the breakout rooms UI renders, plus the code → copy mapping.
 *
 * Pure module: no React, no Convex runtime, no hooks. It also owns the breakout type
 * aliases so every component and hook reads the same shapes. The strings are the exact
 * copy from the UI design `jd7576b98h3r60yc7avybayspd8k58zk`; tests assert them literally.
 *
 * Every mapping below is a closed switch over a backend vocabulary, so a new code cannot be
 * added without this module failing to compile; the complexity is the vocabulary itself.
 */
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  BREAKOUT_ACTIVE_CAP_PER_PARENT,
  BREAKOUT_PROVIDERS,
  type BreakoutDockerState,
  type BreakoutProvider,
  type BreakoutProviderCredential,
} from '@workspace/backend/src/domain/entities/breakout-room';
import type {
  BreakoutRoomContext,
  BreakoutRoomRow,
  BreakoutRoomSummary,
} from '@workspace/backend/src/domain/usecase/breakout/breakout-read-model';
import type { BreakoutAvailability } from '@workspace/backend/src/domain/usecase/breakout/create-breakout-room';
import { ConvexError } from 'convex/values';

export type { BreakoutRoomContext, BreakoutRoomRow, BreakoutRoomSummary };
export type { BreakoutAvailability };

export type BreakoutBlockedReason = NonNullable<BreakoutAvailability['blockedReason']>;
export type BreakoutCannotSendReason = NonNullable<BreakoutRoomContext['cannotSendReason']>;
export type BreakoutProvisioningStep = NonNullable<BreakoutRoomRow['provisioningStep']>;
export type BreakoutLifecycleRemedy =
  | 'fix_docker'
  | 'store_credential'
  | 'free_capacity'
  | 'check_image'
  | 'remove_container'
  | 'retry';
export type BreakoutFeatureNoticeKind = 'processes' | 'agentic';

/** Deploy seed: the parent backlog item a new room is created from. */
export interface BreakoutRoomSeed {
  backlogItemId: Id<'chatroom_backlog'>;
  /** Plain text, 1–100 chars: prefills the name field and heads the seed block. */
  title: string;
}

/** The parent backlog's claim label (product spec story 13). One literal, three surfaces. */
export function breakoutClaimLabel(roomName: string): string {
  return `In breakout: ${roomName}`;
}

/** The one fallback for a create refusal with no recognised code. */
export const CREATE_ERROR_FALLBACK = 'Could not create this room. Try again.';

/** The one fallback for a restart refusal with no recognised code. */
export const RESTART_ERROR_FALLBACK = 'Could not restart this room. Try again.';

/**
 * Shared by create and restart: the room image cannot run the harness the room was started with.
 * P4/P5 add `BREAKOUT_HARNESS_UNSUPPORTED` to the room start path (container preflight and the
 * agent-target guard), and the daemon reports it as a room runtime failure, so both mutations
 * must name it instead of falling back.
 */
const HARNESS_UNSUPPORTED_COPY =
  'The room image on this machine cannot run the chosen harness. Retire the room and create it again.';

/** The one fallback for a lifecycle failure with no recognised code. */
export const LIFECYCLE_ERROR_FALLBACK = 'The room failed to start. Restart the room to try again.';

/** Shown while the availability query has not answered yet (list header and create dialog). */
export const CHECKING_AVAILABILITY_REASON = 'Checking Docker and credentials…';

/** Shown when a stopped room's machine is no longer the parent's seed machine. */
export const MACHINE_NOT_SEED_MACHINE_REASON =
  "This room runs on a different machine. Restart it from that machine's chatroom.";

const RUNNING_CAP_REACHED_GENERIC =
  'This machine already runs the maximum number of breakout rooms. Stop or retire one to create another.';

// fallow-ignore-next-line complexity
export function blockedReasonCopy(
  reason: BreakoutBlockedReason,
  input: {
    machineName: string | null;
    runningRoomNames: readonly string[];
    runningCap: number;
  }
): string {
  const machine = input.machineName ?? 'this machine';
  const machineAtStart = input.machineName ?? 'This machine';
  switch (reason) {
    case 'parent_no_primary_workspace':
      return 'This chatroom has no primary workspace. Select a workspace first.';
    case 'parent_archived':
      return 'This chatroom is archived, so new breakout rooms cannot be created. Existing rooms stay readable.';
    case 'machine_offline':
      return `${machineAtStart} is offline. Rooms can be created when it reconnects.`;
    case 'docker_not_installed':
      return `Docker is not installed on ${machine}. Install Docker, then refresh.`;
    case 'docker_engine_down':
      return `Docker is installed on ${machine}, but its engine is not responding. Start Docker, then refresh.`;
    case 'docker_unknown':
      return `Docker status on ${machine} is not known yet. Refresh the machine's capabilities.`;
    case 'no_breakout_credential':
      return `No breakout credential is stored on ${machine}. Store a Claude token or an OpenCode key.`;
    case 'running_cap_reached': {
      const names = input.runningRoomNames.slice(0, input.runningCap);
      return `${machineAtStart} already runs ${input.runningCap} breakout rooms: ${names.join(', ')}. Stop or retire one to create another.`;
    }
    case 'active_cap_reached':
      return `This chatroom already has ${BREAKOUT_ACTIVE_CAP_PER_PARENT} active breakout rooms. Retire one to create another.`;
  }
}

/** `null` only when the room can be created. */
export function createDisabledReason(availability: BreakoutAvailability): string | null {
  if (availability.canCreate) return null;
  if (availability.blockedReason) {
    return blockedReasonCopy(availability.blockedReason, {
      machineName: availability.machineName,
      runningRoomNames: availability.runningRoomNames,
      runningCap: availability.runningCap,
    });
  }
  return CREATE_ERROR_FALLBACK;
}

/**
 * Why this row's Restart is disabled, or null when it can restart.
 *
 * Mirrors the backend gate: the create/restart parent reasons come first (`active_cap_reached`
 * gates creation only, so it does not disable a restart), then the room must still be on the
 * parent's seed machine because its clone and container cannot move.
 */
// fallow-ignore-next-line complexity
export function restartDisabledReason(
  room: Pick<BreakoutRoomRow, 'machineId' | 'lifecycle'>,
  availability: BreakoutAvailability | undefined
): string | null {
  if (availability === undefined) return CHECKING_AVAILABILITY_REASON;

  const selfCountsAsRunning =
    room.lifecycle === 'provisioning' &&
    availability.blockedReason === 'running_cap_reached' &&
    availability.runningCount - 1 < availability.runningCap;
  if (availability.blockedReason !== 'active_cap_reached' && !selfCountsAsRunning) {
    const parentReason = createDisabledReason(availability);
    if (parentReason !== null) return parentReason;
  }

  return room.machineId === availability.machineId ? null : MACHINE_NOT_SEED_MACHINE_REASON;
}

// fallow-ignore-next-line complexity
export function cannotSendCopy(
  reason: BreakoutCannotSendReason,
  machineName: string | null
): string {
  switch (reason) {
    case 'retired':
      return 'This room is retired and read-only. Its history is kept.';
    case 'parent_archived':
      return 'The parent chatroom is archived. This room is read-only.';
    case 'machine_offline':
      return `${machineName ?? 'This machine'} is offline. Messages can be sent when it reconnects.`;
    // Dormant support: no backend path returns `starting`. A provisioning room accepts and queues
    // user messages (see memory/architecture/breakout-rooms.md, Accepted deviations), so this
    // tested notice stays for a read-model change that one day reports it; the copy is exact.
    case 'starting':
      return 'This room is starting. You can send messages once it is running.';
  }
}

// fallow-ignore-next-line complexity
export function lifecycleErrorCopy(code: string | undefined): string {
  switch (code) {
    case 'BREAKOUT_SEED_FAILED':
      return 'Could not copy the parent workspace. Restart the room to try again.';
    case 'BREAKOUT_IMAGE_UNAVAILABLE':
      return 'The runtime image could not be pulled. Check Docker and your network, then restart the room.';
    case 'BREAKOUT_CONTAINER_START_FAILED':
      return 'The container did not start. Restart the room to try again.';
    case 'BREAKOUT_CONTAINER_NAME_CONFLICT':
      return "Another container already uses this room's name. Remove it in Docker, then restart the room.";
    case 'BREAKOUT_DOCKER_NOT_READY':
      return "Docker is not ready on the room's machine. Start Docker. Refresh the machine's capabilities. Restart the room.";
    case 'BREAKOUT_HARNESS_CREDENTIAL_MISSING':
      return "The room has no stored harness credential. Run the command below on the room's machine. Refresh the machine's capabilities. Restart the room.";
    case 'BREAKOUT_RUNNING_CAP_REACHED':
      return "The room's machine already runs its maximum number of breakout rooms. Stop or retire a room in the parent chatroom. Restart this room.";
    default:
      // `BREAKOUT_GATEWAY_UNAVAILABLE` and unknown codes deliberately use the default.
      return LIFECYCLE_ERROR_FALLBACK;
  }
}

// Keep each backend error code mapped in one closed remedy switch.
// fallow-ignore-next-line complexity
export function lifecycleErrorRemedy(code: string | undefined): BreakoutLifecycleRemedy {
  switch (code) {
    case 'BREAKOUT_DOCKER_NOT_READY':
      return 'fix_docker';
    case 'BREAKOUT_HARNESS_CREDENTIAL_MISSING':
      return 'store_credential';
    case 'BREAKOUT_RUNNING_CAP_REACHED':
      return 'free_capacity';
    case 'BREAKOUT_IMAGE_UNAVAILABLE':
      return 'check_image';
    case 'BREAKOUT_CONTAINER_NAME_CONFLICT':
      return 'remove_container';
    default:
      return 'retry';
  }
}

const BREAKOUT_SETUP_HEADLINES: Record<BreakoutLifecycleRemedy, string> = {
  fix_docker: 'Docker is not ready',
  store_credential: 'A harness credential is missing',
  free_capacity: 'The machine is at its room limit',
  check_image: 'The runtime image is unavailable',
  remove_container: 'A container name conflict blocks the room',
  retry: 'The room failed to start',
};

export function breakoutSetupHeadline(remedy: BreakoutLifecycleRemedy): string {
  return BREAKOUT_SETUP_HEADLINES[remedy];
}

export function failedDuringStageCopy(step: BreakoutProvisioningStep | undefined): string {
  switch (step) {
    case 'seeding':
      return 'Failed while copying the workspace.';
    case 'pulling_image':
      return 'Failed while pulling the runtime image.';
    case 'starting_container':
      return 'Failed while starting the container.';
    default:
      return 'Failed before setup started.';
  }
}

// Keep the elapsed-time ranges explicit so copy boundaries stay reviewable.
// fallow-ignore-next-line complexity
export function stageElapsedCopy(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (seconds < 10) return 'In this stage for a few seconds.';
  if (seconds < 60) return `In this stage for ${seconds} seconds.`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `In this stage for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
  const hours = Math.floor(minutes / 60);
  return `In this stage for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`;
}

export function stalledReasonCopy(
  step: BreakoutProvisioningStep | undefined,
  machineName: string
): string {
  if (step === undefined) {
    return `The daemon on ${machineName} has not started the setup. Check that the daemon runs, then restart the room.`;
  }
  return 'The room has not reported progress for longer than this stage allows. Restart the room to try again.';
}

export function provisioningStepCopy(step: BreakoutProvisioningStep | undefined): string {
  switch (step) {
    case 'seeding':
      return 'Copying workspace…';
    case 'pulling_image':
      return 'Pulling runtime image…';
    case 'starting_container':
      return 'Starting container…';
    default:
      return 'Starting…';
  }
}

// fallow-ignore-next-line complexity
export function dockerShortReason(state: BreakoutDockerState): string {
  switch (state) {
    case 'not_installed':
      return 'Docker not installed';
    case 'engine_down':
      return 'Docker engine not responding';
    case 'unknown':
      return 'Docker status unknown';
    case 'ready':
      return 'Docker ready';
  }
}

/**
 * The restart refusals with their own copy. A lookup rather than a switch: a switch adds one
 * complexity point per case, and restart refusals are data, not branches.
 */
const RESTART_ERROR_COPY: ReadonlyMap<string, string> = new Map([
  [
    'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
    'This harness has no stored credential on the machine. Store one with `chatroom machine breakout-credential set`.',
  ],
  ['BREAKOUT_HARNESS_UNSUPPORTED', HARNESS_UNSUPPORTED_COPY],
  ['BREAKOUT_RUNNING_CAP_REACHED', RUNNING_CAP_REACHED_GENERIC],
  ['BREAKOUT_MACHINE_NOT_SEED_MACHINE', MACHINE_NOT_SEED_MACHINE_REASON],
]);

export function restartErrorCopy(code: string | undefined): string {
  return RESTART_ERROR_COPY.get(code ?? '') ?? RESTART_ERROR_FALLBACK;
}

// fallow-ignore-next-line complexity
export function createErrorCopy(code: string | undefined): string {
  switch (code) {
    case 'BREAKOUT_DOCKER_NOT_READY':
      return 'Docker is not ready on this machine. Check the notice above.';
    case 'BREAKOUT_HARNESS_CREDENTIAL_MISSING':
      return 'This harness has no stored credential on the machine. Store one with `chatroom machine breakout-credential set`.';
    case 'BREAKOUT_HARNESS_UNSUPPORTED':
      return HARNESS_UNSUPPORTED_COPY;
    case 'BREAKOUT_RUNNING_CAP_REACHED':
      return RUNNING_CAP_REACHED_GENERIC;
    case 'BREAKOUT_ACTIVE_CAP_REACHED':
      return `This chatroom already has ${BREAKOUT_ACTIVE_CAP_PER_PARENT} active breakout rooms. Retire one to create another.`;
    case 'BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE':
      return 'This chatroom has no primary workspace. Select a workspace first.';
    case 'BREAKOUT_MACHINE_OFFLINE':
      return 'The machine is offline. Try again when it reconnects.';
    case 'BREAKOUT_PARENT_ARCHIVED':
      return 'This chatroom is archived, so new breakout rooms cannot be created.';
    case 'BACKLOG_ITEM_ALREADY_CLAIMED':
      return 'This backlog item is already deployed in a breakout room.';
    case 'INVALID_ITEM_STATUS':
      return 'Only an item in the backlog can be deployed.';
    case 'CONTENT_EMPTY':
      return 'This backlog item has no content to send to the room.';
    case 'CHATROOM_NOT_ACTIVE':
      return 'The room is not active, so the backlog item could not be sent.';
    default:
      return CREATE_ERROR_FALLBACK;
  }
}

/** The `code` of a backend `ConvexError` payload, or undefined for anything else. */
export function breakoutErrorCode(error: unknown): string | undefined {
  if (!(error instanceof ConvexError)) return undefined;
  const data = error.data as { code?: unknown } | null | undefined;
  return typeof data?.code === 'string' ? data.code : undefined;
}

export function retiredReasonCopy(reason: 'user' | 'machine_deleted'): string {
  return reason === 'machine_deleted' ? 'retired with its machine' : 'retired';
}

export function featureNoticeCopy(kind: BreakoutFeatureNoticeKind): string {
  return kind === 'processes'
    ? "Commands can't run in breakout rooms. Run them in the parent chatroom."
    : "Agentic queries aren't available in breakout rooms.";
}

const PROVIDER_CREDENTIAL_LABEL: Record<BreakoutProvider, string> = {
  anthropic: 'Claude token',
  opencode: 'OpenCode key',
};

/** One stored-provider line: the provider it describes and the sentence the dialog shows. */
export interface BreakoutCredentialLine {
  provider: BreakoutProvider;
  text: string;
}

/** The machine's stored-provider summary lines, in BREAKOUT_PROVIDERS order. */
export function providerCredentialLines(
  credentials: Record<BreakoutProvider, BreakoutProviderCredential>,
  machineName: string | null
): BreakoutCredentialLine[] {
  const machine = machineName ?? 'this machine';
  return BREAKOUT_PROVIDERS.filter((provider) => credentials[provider].configured).map(
    (provider) => ({
      provider,
      text: `${PROVIDER_CREDENTIAL_LABEL[provider]}: stored on ${machine}`,
    })
  );
}

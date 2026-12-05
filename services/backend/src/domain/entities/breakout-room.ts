/**
 * Breakout room entity: lifecycle, Docker/credential capability vocabulary and display state.
 *
 * Pure module — no Convex context and no I/O. The schema, the backend use cases, the daemon
 * capability report and the webapp types read the same constants from here.
 *
 * A breakout room is an ordinary `chatroom_rooms` row plus one `chatroom_breakoutRooms` row.
 * `chatroom_rooms.breakoutParentId` is set at insert and never patched; its presence is what
 * makes a room a breakout room and keeps it out of the main chatroom listings.
 */

// fallow-ignore-file unused-export unused-type
// The vocabulary and validators here are the PR 1 contract: the schema, the breakout runtime
// (P3), the daemon capability report (P6) and the webapp types consume the rest of it later.

import { v } from 'convex/values';

import { MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS } from '../../../config/reliability';

/** Lifecycle of one breakout room. `retired` is terminal. */
export const BREAKOUT_LIFECYCLES = [
  'provisioning',
  'running',
  'stopped',
  'failed',
  'retired',
] as const;
export type BreakoutLifecycle = (typeof BREAKOUT_LIFECYCLES)[number];

export const breakoutLifecycleValidator = v.union(
  ...BREAKOUT_LIFECYCLES.map((lifecycle) => v.literal(lifecycle))
);

/** Docker readiness per machine, as reported by the daemon. `unknown` means detection failed. */
export const BREAKOUT_DOCKER_STATES = ['not_installed', 'engine_down', 'ready', 'unknown'] as const;
export type BreakoutDockerState = (typeof BREAKOUT_DOCKER_STATES)[number];

export const breakoutDockerStateValidator = v.union(
  ...BREAKOUT_DOCKER_STATES.map((state) => v.literal(state))
);

export const breakoutDockerCapabilityValidator = v.object({
  state: breakoutDockerStateValidator,
  serverVersion: v.optional(v.string()),
  operatingSystem: v.optional(v.string()),
  reason: v.optional(v.string()),
});

export type BreakoutDockerCapability = {
  state: BreakoutDockerState;
  serverVersion?: string | undefined;
  operatingSystem?: string | undefined;
  reason?: string | undefined;
};

/** Credential kinds the host stores for the container (`oauth_token` = `claude setup-token`). */
export const BREAKOUT_CREDENTIAL_KINDS = ['oauth_token', 'api_key'] as const;
export type BreakoutCredentialKind = (typeof BREAKOUT_CREDENTIAL_KINDS)[number];

export const breakoutCredentialKindValidator = v.union(
  ...BREAKOUT_CREDENTIAL_KINDS.map((kind) => v.literal(kind))
);

/** Credential providers a breakout room may receive one key for. */
export const BREAKOUT_PROVIDERS = ['anthropic', 'opencode'] as const;
export type BreakoutProvider = (typeof BREAKOUT_PROVIDERS)[number];

export const breakoutProviderValidator = v.union(
  ...BREAKOUT_PROVIDERS.map((provider) => v.literal(provider))
);

/** What a machine reports about one provider; the secret never leaves the host. */
export const breakoutProviderCredentialValidator = v.object({
  configured: v.boolean(),
  kind: v.optional(breakoutCredentialKindValidator),
});

export type BreakoutProviderCredential = {
  configured: boolean;
  kind?: BreakoutCredentialKind | undefined;
};

/** What a machine reports about breakout readiness. The secret never leaves the host. */
export const breakoutCapabilityReportValidator = v.object({
  docker: breakoutDockerCapabilityValidator,
  claudeCredential: breakoutProviderCredentialValidator,
  /** Absent on rows and reports written before PR 3: read it as not configured. */
  opencodeCredential: v.optional(breakoutProviderCredentialValidator),
});

export type BreakoutCapabilityReport = {
  docker: BreakoutDockerCapability;
  claudeCredential: BreakoutProviderCredential;
  opencodeCredential?: BreakoutProviderCredential | undefined;
};

/** Harnesses a breakout room image runs. Cursor and Codex remain unsupported. */
export const BREAKOUT_SUPPORTED_HARNESSES = ['claude-sdk', 'opencode-sdk', 'pi-sdk'] as const;
export type BreakoutSupportedHarness = (typeof BREAKOUT_SUPPORTED_HARNESSES)[number];

/** Which provider credential each supported harness needs. */
export const BREAKOUT_PROVIDER_FOR_HARNESS: Record<BreakoutSupportedHarness, BreakoutProvider> = {
  'claude-sdk': 'anthropic',
  'opencode-sdk': 'opencode',
  'pi-sdk': 'opencode',
};

/** The command that stores one provider's credential (shown in UI and errors). */
export const BREAKOUT_CREDENTIAL_COMMANDS: Record<BreakoutProvider, string> = {
  anthropic: 'chatroom machine breakout-credential set',
  opencode: 'chatroom machine breakout-credential set --provider opencode',
};

/** D7: rooms in `provisioning` or `running` per machine. */
export const BREAKOUT_RUNNING_CAP_PER_MACHINE = 3;

/** Non-retired rooms per parent chatroom. */
export const BREAKOUT_ACTIVE_CAP_PER_PARENT = 20;

/** What the room list renders, derived from lifecycle + machine + attention + task state. */
export const BREAKOUT_DISPLAY_STATUSES = [
  'starting',
  'running',
  'waiting_for_you',
  'idle',
  'stopped',
  'failed',
  'retired',
  'machine_offline',
] as const;
export type BreakoutDisplayStatus = (typeof BREAKOUT_DISPLAY_STATUSES)[number];

/**
 * Daemon-only failure codes written into `chatroom_breakoutRooms.lifecycleError.code`.
 * They are stored as strings and never thrown, so they are deliberately absent from
 * `BACKEND_ERROR_CODES`.
 */
export const BREAKOUT_LIFECYCLE_ERROR_CODES = [
  'BREAKOUT_SEED_FAILED',
  'BREAKOUT_IMAGE_UNAVAILABLE',
  'BREAKOUT_CONTAINER_START_FAILED',
  'BREAKOUT_CONTAINER_NAME_CONFLICT',
  'BREAKOUT_GATEWAY_UNAVAILABLE',
  // Admission refusals the daemon reports before setup starts.
  'BREAKOUT_DOCKER_NOT_READY',
  'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
  'BREAKOUT_RUNNING_CAP_REACHED',
] as const;
export type BreakoutLifecycleErrorCode = (typeof BREAKOUT_LIFECYCLE_ERROR_CODES)[number];

export type BreakoutSetupStage = 'seeding' | 'pulling_image' | 'starting_container';

/** Longest gap between lifecycle writes, plus margin, for each setup stage. */
export const BREAKOUT_PROVISIONING_STALL_MS: Record<BreakoutSetupStage | 'pending', number> = {
  pending: MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS + 60_000,
  seeding: 10 * 60_000,
  pulling_image: 15 * 60_000,
  starting_container: 3 * 60_000,
};

/** True when a provisioning room has had no lifecycle write for longer than its stage allows. */
export function isBreakoutProvisioningStalled(
  room: {
    lifecycle: BreakoutLifecycle;
    provisioningStep?: BreakoutSetupStage | undefined;
    lifecycleUpdatedAt: number;
  },
  now: number
): boolean {
  if (room.lifecycle !== 'provisioning') return false;
  return (
    now - room.lifecycleUpdatedAt >
    BREAKOUT_PROVISIONING_STALL_MS[room.provisioningStep ?? 'pending']
  );
}

/** Docker container name for a room. Stable across restarts; also the container's identity. */
export function breakoutContainerName(chatroomId: string): string {
  return `chatroom-breakout-${chatroomId}`;
}

/**
 * The CLI/prompt surface a room talks to. Breakout rooms use `chatroom breakout`; main rooms
 * keep `chatroom`. Defined here so the backend and the prompt layer agree on one rule.
 */
export function resolveCommandSurface(room: { breakoutParentId?: unknown }): 'main' | 'breakout' {
  return room.breakoutParentId === undefined ? 'main' : 'breakout';
}

/** True when the latest review trigger is later than the last time the user looked. */
// fallow-ignore-next-line complexity
export function needsUserAttention(attention: {
  handoffToUserAt?: number;
  backlogReviewAt?: number;
  agentErrorAt?: number;
  seenAt?: number;
}): boolean {
  const latestTrigger = Math.max(
    attention.handoffToUserAt ?? 0,
    attention.backlogReviewAt ?? 0,
    attention.agentErrorAt ?? 0
  );
  return latestTrigger > (attention.seenAt ?? 0);
}

/**
 * Display precedence, highest first:
 * retired > machine_offline > failed > starting > stopped > waiting_for_you > running > idle.
 *
 * `hasInProgressTask` only matters for a running, online, quiet room; `needsUser` outranks it.
 */
// fallow-ignore-next-line complexity
export function deriveBreakoutDisplayStatus(input: {
  lifecycle: BreakoutLifecycle;
  machineOnline: boolean;
  needsUser: boolean;
  hasInProgressTask: boolean;
}): BreakoutDisplayStatus {
  if (input.lifecycle === 'retired') return 'retired';
  if (!input.machineOnline) return 'machine_offline';
  if (input.lifecycle === 'failed') return 'failed';
  if (input.lifecycle === 'provisioning') return 'starting';
  if (input.lifecycle === 'stopped') return 'stopped';
  if (input.needsUser) return 'waiting_for_you';
  if (input.hasInProgressTask) return 'running';
  return 'idle';
}

/** True for a workspace row the breakout runtime owns; machine-wide listings hide these. */
export function isBreakoutWorkspace(row: { scope?: 'breakout' | undefined }): boolean {
  return row.scope === 'breakout';
}

/**
 * Working dirs one machine's breakout workspaces own. No other chatroom may register or select
 * them, and no machine-wide listing may report them.
 */
export function reservedBreakoutWorkingDirs(
  rows: readonly { workingDir: string; scope?: 'breakout' | undefined }[]
): Set<string> {
  return new Set(rows.filter(isBreakoutWorkspace).map((row) => row.workingDir));
}

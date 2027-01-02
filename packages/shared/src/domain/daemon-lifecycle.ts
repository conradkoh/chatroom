/**
 * Machine daemon life-cycle contract shared by the CLI, the daemon and the
 * desktop client.
 *
 * This module is pure and isomorphic: no Node imports. It holds the nine
 * daemon states, the status snapshot, the command result, the single status
 * derivation, and the wording functions that the CLI status text and the
 * desktop card both print.
 */

export const DAEMON_STATES = [
  'unknown',
  'not_installed',
  'installed_and_stopped',
  'running_and_current',
  'running_and_update_available',
  'starting',
  'updating',
  'restarting',
  'failed',
] as const;
export type DaemonState = (typeof DAEMON_STATES)[number];

export const DAEMON_STATE_LABELS: Record<DaemonState, string> = {
  unknown: 'Checking the daemon…',
  not_installed: 'Chatroom CLI not installed',
  installed_and_stopped: 'Daemon stopped',
  running_and_current: 'Daemon running and current',
  running_and_update_available: 'Daemon update available',
  starting: 'Starting the daemon…',
  updating: 'Updating the chatroom CLI…',
  restarting: 'Restarting the daemon…',
  failed: 'Daemon needs attention',
};

export const DAEMON_MAX_CONSECUTIVE_RESTARTS = 5;
export const DAEMON_SUPERVISION_BASE_DELAY_MS = 30_000;
export const DAEMON_SUPERVISION_MAX_DELAY_MS = 300_000;
export const DAEMON_READY_TIMEOUT_MS = 30_000;
export const DAEMON_STABLE_RUN_MS = 300_000;
export const DAEMON_ACTION_WAIT_MS = 45_000;
export const CHATROOM_CLI_MIN_NODE_VERSION = '22.16.0';
export const CHATROOM_CLI_LATEST_URL = 'https://registry.npmjs.org/chatroom-cli/latest';
export const CHATROOM_CLI_INSTALL_COMMAND = 'npm install -g chatroom-cli@latest';
export const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download';
export const DESKTOP_USER_ID_GLOBAL = '__chatroomDesktopUserId';
export const LOCAL_WEB_HEALTH_SERVICE = 'v2-local-web';

export type DaemonUrlIssue = 'not_local' | 'not_http' | 'unexpected_service';

export type PrerequisiteId = 'node' | 'npm' | 'chatroom_cli' | 'sign_in' | 'daemon';

export type PrerequisiteReason =
  | 'node_missing'
  | 'node_old'
  | 'npm_missing'
  | 'cli_missing'
  | 'cli_unsupported'
  | 'sign_in_missing'
  | 'sign_in_invalid'
  | 'sign_in_unavailable'
  | 'sign_in_owner_mismatch'
  | 'daemon_stopped'
  | 'daemon_not_local'
  | 'daemon_not_http'
  | 'daemon_unexpected_service';

export type PrerequisiteAction =
  | { kind: 'copy_command'; command: string }
  | { kind: 'open_url'; url: string }
  | { kind: 'open_settings' };

export type PrerequisiteCheck = {
  id: PrerequisiteId;
  ok: boolean;
  reason: PrerequisiteReason | null;
  action: PrerequisiteAction | null;
};

export type DaemonFailureCode =
  | 'PREREQUISITE_MISSING'
  | 'START_FAILED'
  | 'START_TIMEOUT'
  | 'RESTART_FAILED'
  | 'RESTART_TIMEOUT'
  | 'RESTART_LIMIT_REACHED'
  | 'UPDATE_NPM_NOT_AVAILABLE'
  | 'UPDATE_VERSION_CHECK_FAILED'
  | 'UPDATE_INSTALL_FAILED'
  | 'UPDATE_RESTART_FAILED'
  | 'STOP_FAILED';

export type DaemonFailure = {
  code: DaemonFailureCode;
  detail: string | null;
  fallbackCommand: string | null;
};

export type DaemonRestartHistory = {
  count: number;
  lastRestartAt: number | null;
  consecutive: number;
  limit: number;
};

export type DaemonActions = {
  canStart: boolean;
  canRestart: boolean;
  canUpdate: boolean;
};

export type MachineOwnership =
  'owned' | 'owned_by_another_user' | 'not_registered' | 'unknown' | null;

export type DaemonStatusSnapshot = {
  state: DaemonState;
  daemonUrl: string;
  daemonUrlIssue: DaemonUrlIssue | null;
  cliVersion: string | null;
  daemonVersion: string | null;
  daemonPid: number | null;
  latestVersion: string | null;
  ownerUserId: string | null;
  machineOwnership: MachineOwnership;
  inAppActions: boolean;
  prerequisites: PrerequisiteCheck[];
  failure: DaemonFailure | null;
  restart: DaemonRestartHistory;
  actions: DaemonActions;
};

export type DaemonCommandResult = { ok: boolean; snapshot: DaemonStatusSnapshot };

export type DaemonHealthView = {
  reachable: boolean;
  serviceMatched: boolean;
  version: string | null;
  pid: number | null;
};

export type DaemonSupervisorPhase =
  'starting' | 'running' | 'waiting_restart' | 'failed' | 'stopped';

export type DaemonSupervisorView = {
  alive: boolean;
  phase: DaemonSupervisorPhase;
  restartCount: number;
  lastRestartAt: number | null;
  consecutiveCrashes: number;
  limit: number;
  failure: { code: 'RESTART_LIMIT_REACHED'; detail: string | null } | null;
};

export type DaemonAuthSession = 'valid' | 'invalid' | 'unavailable' | 'not_authenticated';

export type DaemonAuthView = {
  authenticated: boolean;
  session: DaemonAuthSession;
  userId: string | null;
  machineOwnership: MachineOwnership;
};

export type DaemonStatusFacts = {
  daemonUrl: string;
  daemonUrlIssue: DaemonUrlIssue | null;
  inAppActions: boolean;
  cliVersion: string | null;
  cliSupported: boolean;
  nodeVersion: string | null;
  npmAvailable: boolean;
  health: DaemonHealthView;
  pidFileLive: boolean;
  supervisor: DaemonSupervisorView | null;
  auth: DaemonAuthView | null;
  expectedOwnerUserId: string | null;
  latestVersion: string | null;
};

// ─── Parsing helpers ─────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

const DAEMON_STATE_SET: ReadonlySet<string> = new Set(DAEMON_STATES);

const DAEMON_URL_ISSUES: ReadonlySet<string> = new Set<DaemonUrlIssue>([
  'not_local',
  'not_http',
  'unexpected_service',
]);

const PREREQUISITE_IDS: ReadonlySet<string> = new Set<PrerequisiteId>([
  'node',
  'npm',
  'chatroom_cli',
  'sign_in',
  'daemon',
]);

const PREREQUISITE_REASONS: ReadonlySet<string> = new Set<PrerequisiteReason>([
  'node_missing',
  'node_old',
  'npm_missing',
  'cli_missing',
  'cli_unsupported',
  'sign_in_missing',
  'sign_in_invalid',
  'sign_in_unavailable',
  'sign_in_owner_mismatch',
  'daemon_stopped',
  'daemon_not_local',
  'daemon_not_http',
  'daemon_unexpected_service',
]);

const DAEMON_FAILURE_CODES: ReadonlySet<string> = new Set<DaemonFailureCode>([
  'PREREQUISITE_MISSING',
  'START_FAILED',
  'START_TIMEOUT',
  'RESTART_FAILED',
  'RESTART_TIMEOUT',
  'RESTART_LIMIT_REACHED',
  'UPDATE_NPM_NOT_AVAILABLE',
  'UPDATE_VERSION_CHECK_FAILED',
  'UPDATE_INSTALL_FAILED',
  'UPDATE_RESTART_FAILED',
  'STOP_FAILED',
]);

const MACHINE_OWNERSHIPS: ReadonlySet<string> = new Set<Exclude<MachineOwnership, null>>([
  'owned',
  'owned_by_another_user',
  'not_registered',
  'unknown',
]);

function isDaemonState(value: unknown): value is DaemonState {
  return typeof value === 'string' && DAEMON_STATE_SET.has(value);
}

function isDaemonUrlIssue(value: unknown): value is DaemonUrlIssue {
  return typeof value === 'string' && DAEMON_URL_ISSUES.has(value);
}

function isPrerequisiteId(value: unknown): value is PrerequisiteId {
  return typeof value === 'string' && PREREQUISITE_IDS.has(value);
}

function isPrerequisiteReason(value: unknown): value is PrerequisiteReason {
  return typeof value === 'string' && PREREQUISITE_REASONS.has(value);
}

function isDaemonFailureCode(value: unknown): value is DaemonFailureCode {
  return typeof value === 'string' && DAEMON_FAILURE_CODES.has(value);
}

function isMachineOwnership(value: unknown): value is MachineOwnership {
  if (value === null) return true;
  return typeof value === 'string' && MACHINE_OWNERSHIPS.has(value);
}

// ─── Version helpers ─────────────────────────────────────────────────────────

export function parseVersion(text: string): string | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text.trim());
  if (match === null) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

// fallow-ignore-next-line complexity
export function compareVersions(a: string, b: string): number {
  const parsedA = parseVersion(a);
  const parsedB = parseVersion(b);
  if (parsedA === null || parsedB === null) {
    if (parsedA === parsedB) return 0;
    return parsedA === null ? -1 : 1;
  }
  const partsA = parsedA.split('.').map(Number);
  const partsB = parsedB.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (partsA[index] ?? 0) - (partsB[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// ─── URL helpers ─────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isHttpDaemonUrl(url: string): boolean {
  const parsed = parseUrl(url);
  return parsed !== null && parsed.protocol === 'http:';
}

// fallow-ignore-next-line complexity
export function isLocalDaemonHost(url: string): boolean {
  const parsed = parseUrl(url);
  if (parsed === null) return false;
  const host = parsed.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

// fallow-ignore-next-line complexity
export function daemonHttpPort(url: string): number | null {
  const parsed = parseUrl(url);
  if (parsed === null) return null;
  if (parsed.port !== '') {
    const port = Number.parseInt(parsed.port, 10);
    return Number.isFinite(port) && port > 0 ? port : null;
  }
  return parsed.protocol === 'http:' ? 80 : null;
}

export function healthUrlFor(url: string): string | null {
  const parsed = parseUrl(url);
  if (parsed === null) return null;
  return `${parsed.origin}/health`;
}

// fallow-ignore-next-line complexity
export function deriveDaemonUrlIssue(url: string, health: DaemonHealthView): DaemonUrlIssue | null {
  if (!isLocalDaemonHost(url)) return 'not_local';
  if (!isHttpDaemonUrl(url)) return 'not_http';
  if (health.reachable && !health.serviceMatched) return 'unexpected_service';
  return null;
}

// ─── Command formatting ──────────────────────────────────────────────────────

export function formatDaemonStartCommand(ownerUserId: string | null): string {
  return `chatroom machine daemon start --owner-user-id ${ownerUserId ?? '<userId>'}`;
}

export function formatDaemonAuthLoginCommand(ownerUserId: string | null, force = false): string {
  const base = `chatroom auth login --owner-user-id ${ownerUserId ?? '<userId>'}`;
  return force ? `${base} --force` : base;
}

// ─── Status derivation ───────────────────────────────────────────────────────

function okCheck(id: PrerequisiteId): PrerequisiteCheck {
  return { id, ok: true, reason: null, action: null };
}

function failedCheck(
  id: PrerequisiteId,
  reason: PrerequisiteReason,
  action: PrerequisiteAction
): PrerequisiteCheck {
  return { id, ok: false, reason, action };
}

function copyCommand(command: string): PrerequisiteAction {
  return { kind: 'copy_command', command };
}

function openNodeDownload(): PrerequisiteAction {
  return { kind: 'open_url', url: NODE_DOWNLOAD_URL };
}

function validAuthUserId(auth: DaemonAuthView | null): string | null {
  if (auth === null || auth.session !== 'valid') return null;
  return auth.userId;
}

function buildNodeCheck(facts: DaemonStatusFacts): PrerequisiteCheck {
  if (facts.nodeVersion === null) {
    return failedCheck('node', 'node_missing', openNodeDownload());
  }
  if (compareVersions(facts.nodeVersion, CHATROOM_CLI_MIN_NODE_VERSION) < 0) {
    return failedCheck('node', 'node_old', openNodeDownload());
  }
  return okCheck('node');
}

function buildNpmCheck(facts: DaemonStatusFacts): PrerequisiteCheck {
  return facts.npmAvailable
    ? okCheck('npm')
    : failedCheck('npm', 'npm_missing', openNodeDownload());
}

function buildCliCheck(facts: DaemonStatusFacts): PrerequisiteCheck {
  if (facts.cliVersion === null) {
    return failedCheck('chatroom_cli', 'cli_missing', copyCommand(CHATROOM_CLI_INSTALL_COMMAND));
  }
  if (!facts.cliSupported) {
    return failedCheck(
      'chatroom_cli',
      'cli_unsupported',
      copyCommand(CHATROOM_CLI_INSTALL_COMMAND)
    );
  }
  return okCheck('chatroom_cli');
}

// fallow-ignore-next-line complexity
function buildSignInCheck(facts: DaemonStatusFacts): PrerequisiteCheck {
  const auth = facts.auth;
  const action = copyCommand(formatDaemonAuthLoginCommand(facts.expectedOwnerUserId));
  if (auth === null || auth.session === 'not_authenticated') {
    return failedCheck('sign_in', 'sign_in_missing', action);
  }
  if (auth.session === 'unavailable') {
    return failedCheck('sign_in', 'sign_in_unavailable', action);
  }
  if (auth.session === 'invalid') {
    return failedCheck('sign_in', 'sign_in_invalid', action);
  }
  if (
    facts.expectedOwnerUserId !== null &&
    auth.userId !== null &&
    auth.userId !== facts.expectedOwnerUserId
  ) {
    return failedCheck('sign_in', 'sign_in_owner_mismatch', action);
  }
  if (auth.userId === null) {
    return failedCheck('sign_in', 'sign_in_unavailable', action);
  }
  return okCheck('sign_in');
}

// fallow-ignore-next-line complexity
function buildDaemonCheck(facts: DaemonStatusFacts, ownerUserId: string | null): PrerequisiteCheck {
  if (facts.daemonUrlIssue === 'not_local') {
    return failedCheck('daemon', 'daemon_not_local', { kind: 'open_settings' });
  }
  if (facts.daemonUrlIssue === 'not_http') {
    return failedCheck('daemon', 'daemon_not_http', { kind: 'open_settings' });
  }
  if (facts.daemonUrlIssue === 'unexpected_service') {
    return failedCheck('daemon', 'daemon_unexpected_service', { kind: 'open_settings' });
  }
  if (!facts.health.reachable) {
    return failedCheck(
      'daemon',
      'daemon_stopped',
      copyCommand(formatDaemonStartCommand(ownerUserId))
    );
  }
  if (!facts.health.serviceMatched) {
    return failedCheck('daemon', 'daemon_unexpected_service', { kind: 'open_settings' });
  }
  return okCheck('daemon');
}

function buildPrerequisites(
  facts: DaemonStatusFacts,
  ownerUserId: string | null
): PrerequisiteCheck[] {
  return [
    buildNodeCheck(facts),
    buildNpmCheck(facts),
    buildCliCheck(facts),
    buildSignInCheck(facts),
    buildDaemonCheck(facts, ownerUserId),
  ];
}

function prerequisiteFailure(check: PrerequisiteCheck): DaemonFailure {
  const fallbackCommand =
    check.action !== null && check.action.kind === 'copy_command' ? check.action.command : null;
  return { code: 'PREREQUISITE_MISSING', detail: check.id, fallbackCommand };
}

// fallow-ignore-next-line complexity
function isUpdateAvailable(facts: DaemonStatusFacts): boolean {
  if (!facts.cliSupported || facts.cliVersion === null || !facts.health.reachable) return false;
  if (facts.latestVersion !== null && compareVersions(facts.cliVersion, facts.latestVersion) < 0) {
    return true;
  }
  return facts.health.version !== facts.cliVersion;
}

function isSupervisorStarting(supervisor: DaemonSupervisorView | null): boolean {
  if (supervisor === null || !supervisor.alive) return false;
  return supervisor.phase === 'starting' || supervisor.phase === 'waiting_restart';
}

// fallow-ignore-next-line complexity
function deriveFailure(
  facts: DaemonStatusFacts,
  prerequisites: PrerequisiteCheck[],
  ownerUserId: string | null,
  daemonReachable: boolean
): { state: DaemonState; failure: DaemonFailure | null } | null {
  if (daemonReachable) {
    const firstMissing = prerequisites.find((check) => !check.ok);
    if (firstMissing !== undefined) {
      return { state: 'failed', failure: prerequisiteFailure(firstMissing) };
    }
    return null;
  }
  const supervisor = facts.supervisor;
  if (supervisor !== null && (supervisor.phase === 'failed' || supervisor.failure !== null)) {
    return {
      state: 'failed',
      failure: {
        code: 'RESTART_LIMIT_REACHED',
        detail: supervisor.failure?.detail ?? null,
        fallbackCommand: formatDaemonStartCommand(ownerUserId),
      },
    };
  }
  return null;
}

// fallow-ignore-next-line complexity
function deriveStatus(
  facts: DaemonStatusFacts,
  prerequisites: PrerequisiteCheck[],
  ownerUserId: string | null
): { state: DaemonState; failure: DaemonFailure | null } {
  if (facts.cliVersion === null) return { state: 'not_installed', failure: null };
  const daemonReachable = facts.health.reachable && facts.health.serviceMatched;
  if (daemonReachable && isUpdateAvailable(facts)) {
    return { state: 'running_and_update_available', failure: null };
  }
  const failed = deriveFailure(facts, prerequisites, ownerUserId, daemonReachable);
  if (failed !== null) return failed;
  if (daemonReachable) return { state: 'running_and_current', failure: null };
  if (isSupervisorStarting(facts.supervisor) || facts.pidFileLive) {
    return { state: 'starting', failure: null };
  }
  return { state: 'installed_and_stopped', failure: null };
}

function requiredChecksOk(
  prerequisites: PrerequisiteCheck[],
  ids: readonly PrerequisiteId[]
): boolean {
  return ids.every((id) => prerequisites.some((check) => check.id === id && check.ok));
}

// fallow-ignore-next-line complexity
function deriveActions(
  facts: DaemonStatusFacts,
  prerequisites: PrerequisiteCheck[],
  state: DaemonState,
  daemonReachable: boolean,
  updateAvailable: boolean
): DaemonActions {
  const appReady = facts.inAppActions && facts.cliSupported && facts.daemonUrlIssue === null;
  if (!appReady) return { canStart: false, canRestart: false, canUpdate: false };
  const base = requiredChecksOk(prerequisites, ['node', 'chatroom_cli', 'sign_in']);
  return {
    canStart: base && !daemonReachable && state !== 'starting',
    canRestart: base && daemonReachable,
    canUpdate:
      base && requiredChecksOk(prerequisites, ['npm']) && daemonReachable && updateAvailable,
  };
}

function deriveRestartHistory(supervisor: DaemonSupervisorView | null): DaemonRestartHistory {
  if (supervisor === null) {
    return {
      count: 0,
      lastRestartAt: null,
      consecutive: 0,
      limit: DAEMON_MAX_CONSECUTIVE_RESTARTS,
    };
  }
  return {
    count: supervisor.restartCount,
    lastRestartAt: supervisor.lastRestartAt,
    consecutive: supervisor.consecutiveCrashes,
    limit: supervisor.limit,
  };
}

// fallow-ignore-next-line complexity
export function deriveDaemonStatus(facts: DaemonStatusFacts): DaemonStatusSnapshot {
  const ownerUserId = facts.expectedOwnerUserId ?? validAuthUserId(facts.auth);
  const prerequisites = buildPrerequisites(facts, ownerUserId);
  const daemonReachable = facts.health.reachable && facts.health.serviceMatched;
  const updateAvailable = isUpdateAvailable(facts);
  const { state, failure } = deriveStatus(facts, prerequisites, ownerUserId);
  return {
    state,
    daemonUrl: facts.daemonUrl,
    daemonUrlIssue: facts.daemonUrlIssue,
    cliVersion: facts.cliVersion,
    daemonVersion: facts.health.version,
    daemonPid: facts.health.pid,
    latestVersion: facts.latestVersion,
    ownerUserId,
    machineOwnership: facts.auth?.machineOwnership ?? null,
    inAppActions: facts.inAppActions,
    prerequisites,
    failure,
    restart: deriveRestartHistory(facts.supervisor),
    actions: deriveActions(facts, prerequisites, state, daemonReachable, updateAvailable),
  };
}

export function createUnknownDaemonSnapshot(
  daemonUrl: string,
  inAppActions: boolean
): DaemonStatusSnapshot {
  return {
    state: 'unknown',
    daemonUrl,
    daemonUrlIssue: null,
    cliVersion: null,
    daemonVersion: null,
    daemonPid: null,
    latestVersion: null,
    ownerUserId: null,
    machineOwnership: null,
    inAppActions,
    prerequisites: [],
    failure: null,
    restart: {
      count: 0,
      lastRestartAt: null,
      consecutive: 0,
      limit: DAEMON_MAX_CONSECUTIVE_RESTARTS,
    },
    actions: { canStart: false, canRestart: false, canUpdate: false },
  };
}

export function withProgressState(
  snapshot: DaemonStatusSnapshot,
  state: 'starting' | 'updating' | 'restarting'
): DaemonStatusSnapshot {
  return {
    ...snapshot,
    state,
    failure: null,
    actions: { canStart: false, canRestart: false, canUpdate: false },
  };
}

export function withActionFailure(
  snapshot: DaemonStatusSnapshot,
  failure: DaemonFailure
): DaemonStatusSnapshot {
  return { ...snapshot, state: 'failed', failure };
}

export function actionFailedSnapshot(
  action: 'start' | 'restart' | 'update',
  base: DaemonStatusSnapshot,
  detail: string | null
): DaemonStatusSnapshot {
  const code: DaemonFailureCode =
    action === 'start'
      ? 'START_FAILED'
      : action === 'restart'
        ? 'RESTART_FAILED'
        : 'UPDATE_INSTALL_FAILED';
  const fallbackCommand =
    action === 'update' ? CHATROOM_CLI_INSTALL_COMMAND : formatDaemonStartCommand(base.ownerUserId);
  return { ...base, state: 'failed', failure: { code, detail, fallbackCommand } };
}

// ─── Shared wording ──────────────────────────────────────────────────────────

const PREREQUISITE_REASON_TEXT: Record<PrerequisiteReason, string> = {
  node_missing: 'Node.js 22.16 or later is required.',
  node_old: 'Node.js is older than 22.16. Update Node.js, then check again.',
  npm_missing: 'npm is not available. Install Node.js with npm, then check again.',
  cli_missing: 'The chatroom CLI is not installed.',
  cli_unsupported: 'The chatroom CLI is too old for this app. Update it, then check again.',
  sign_in_missing: 'The chatroom CLI is not signed in.',
  sign_in_invalid: 'The chatroom CLI sign-in is no longer valid. Sign in again.',
  sign_in_unavailable: 'Could not check the chatroom CLI sign-in. Check again.',
  sign_in_owner_mismatch:
    'The chatroom CLI is signed in as another user. Sign in as the user signed in to this app.',
  daemon_stopped: 'No daemon answers at the checked URL.',
  daemon_not_local: 'The daemon URL is not on this machine. Use 127.0.0.1, localhost, or [::1].',
  daemon_not_http: 'The daemon URL must use http.',
  daemon_unexpected_service: 'Another service answers at the checked URL.',
};

export function describePrerequisiteReason(reason: PrerequisiteReason, daemonUrl: string): string {
  if (reason === 'daemon_stopped') return `No daemon answers at ${daemonUrl}.`;
  if (reason === 'daemon_unexpected_service') return `Another service answers at ${daemonUrl}.`;
  return PREREQUISITE_REASON_TEXT[reason];
}

// fallow-ignore-next-line complexity
function describeRestartLimit(detail: string | null, restartLimit: number): string {
  if (detail === 'not_ready') {
    return `The daemon stopped after ${restartLimit} automatic restarts because it never became ready.`;
  }
  if (detail !== null && detail.startsWith('exit_code=')) {
    return `The daemon stopped after ${restartLimit} automatic restarts. The last exit code was ${detail.slice(10)}.`;
  }
  if (detail !== null && detail.startsWith('signal=')) {
    return `The daemon stopped after ${restartLimit} automatic restarts. The last signal was ${detail.slice(7)}.`;
  }
  return `The daemon stopped after ${restartLimit} automatic restarts.`;
}

const DAEMON_FAILURE_TEXT: Record<Exclude<DaemonFailureCode, 'RESTART_LIMIT_REACHED'>, string> = {
  PREREQUISITE_MISSING: 'A required prerequisite is missing.',
  START_FAILED: 'The daemon stopped before it became ready.',
  START_TIMEOUT: 'The daemon did not become ready in time.',
  RESTART_FAILED: 'The daemon stopped before it restarted.',
  RESTART_TIMEOUT: 'The daemon did not restart in time.',
  UPDATE_NPM_NOT_AVAILABLE: 'npm is not available. Install Node.js, then try again.',
  UPDATE_VERSION_CHECK_FAILED: 'Could not check the latest chatroom CLI version.',
  UPDATE_INSTALL_FAILED: 'Could not update the chatroom CLI.',
  UPDATE_RESTART_FAILED: 'The chatroom CLI updated, but the daemon did not restart.',
  STOP_FAILED: 'Could not stop the daemon.',
};

export function describeDaemonFailure(
  code: DaemonFailureCode,
  detail: string | null,
  restartLimit: number
): string {
  if (code === 'RESTART_LIMIT_REACHED') return describeRestartLimit(detail, restartLimit);
  return DAEMON_FAILURE_TEXT[code];
}

export function visiblePrerequisiteRows(snapshot: DaemonStatusSnapshot): PrerequisiteCheck[] {
  return snapshot.prerequisites.filter((check) => {
    if (check.ok) return false;
    if (check.id === 'daemon' && snapshot.daemonUrlIssue === null) return false;
    return true;
  });
}

const FALLBACK_BY_STATE: Record<DaemonState, (snapshot: DaemonStatusSnapshot) => string | null> = {
  unknown: () => null,
  running_and_current: () => null,
  not_installed: () => CHATROOM_CLI_INSTALL_COMMAND,
  running_and_update_available: () => CHATROOM_CLI_INSTALL_COMMAND,
  updating: () => CHATROOM_CLI_INSTALL_COMMAND,
  failed: (snapshot) => snapshot.failure?.fallbackCommand ?? null,
  installed_and_stopped: (snapshot) => formatDaemonStartCommand(snapshot.ownerUserId),
  starting: (snapshot) => formatDaemonStartCommand(snapshot.ownerUserId),
  restarting: (snapshot) => formatDaemonStartCommand(snapshot.ownerUserId),
};

export function getDaemonFallbackCommand(snapshot: DaemonStatusSnapshot): string | null {
  return FALLBACK_BY_STATE[snapshot.state](snapshot);
}

export function formatLastRestart(lastRestartAt: number | null): string {
  if (lastRestartAt === null) return 'never';
  return new Date(lastRestartAt).toISOString().slice(0, 19).replace('T', ' ');
}

// ─── Guards ──────────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
export function parseLocalWebHealth(
  value: unknown
): { status: 'ok'; service: string; version?: string; pid?: number } | null {
  if (!isRecord(value)) return null;
  if (value.status !== 'ok' || typeof value.service !== 'string') return null;
  const { version, pid } = value;
  if (version !== undefined && typeof version !== 'string') return null;
  if (pid !== undefined && (typeof pid !== 'number' || !Number.isFinite(pid))) return null;
  return {
    status: 'ok',
    service: value.service,
    ...(version === undefined ? {} : { version }),
    ...(pid === undefined ? {} : { pid }),
  };
}

/** Parse the npm `chatroom-cli/latest` response body into a version string. */
// fallow-ignore-next-line complexity
export function parseLatestVersionResponse(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const version = value.version;
  if (typeof version !== 'string' || version.length === 0) return null;
  return parseVersion(version) ?? version;
}

// fallow-ignore-next-line complexity
function parsePrerequisiteAction(value: unknown): PrerequisiteAction | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'copy_command' && typeof value.command === 'string') {
    return { kind: 'copy_command', command: value.command };
  }
  if (value.kind === 'open_url' && typeof value.url === 'string') {
    return { kind: 'open_url', url: value.url };
  }
  if (value.kind === 'open_settings') {
    return { kind: 'open_settings' };
  }
  return null;
}

// fallow-ignore-next-line complexity
function parsePrerequisiteCheck(value: unknown): PrerequisiteCheck | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  if (!isPrerequisiteId(id)) return null;
  if (typeof value.ok !== 'boolean') return null;
  const reason = value.reason;
  if (reason !== null && !isPrerequisiteReason(reason)) return null;
  const action = value.action === null ? null : parsePrerequisiteAction(value.action);
  if (value.action !== null && action === null) return null;
  return { id, ok: value.ok, reason, action };
}

// fallow-ignore-next-line complexity
function parseFailure(value: unknown): DaemonFailure | null {
  if (value === null) return null;
  if (!isRecord(value)) return null;
  const code = value.code;
  if (!isDaemonFailureCode(code)) return null;
  if (!isNullableString(value.detail) || !isNullableString(value.fallbackCommand)) return null;
  return { code, detail: value.detail, fallbackCommand: value.fallbackCommand };
}

function parsePrerequisiteList(value: unknown): PrerequisiteCheck[] | null {
  if (!Array.isArray(value)) return null;
  const prerequisites: PrerequisiteCheck[] = [];
  for (const rawCheck of value) {
    const check = parsePrerequisiteCheck(rawCheck);
    if (check === null) return null;
    prerequisites.push(check);
  }
  return prerequisites;
}

// fallow-ignore-next-line complexity
function parseRestartHistory(value: unknown): DaemonRestartHistory | null {
  if (!isRecord(value)) return null;
  if (typeof value.count !== 'number' || !isNullableNumber(value.lastRestartAt)) return null;
  if (typeof value.consecutive !== 'number' || typeof value.limit !== 'number') return null;
  return {
    count: value.count,
    lastRestartAt: value.lastRestartAt,
    consecutive: value.consecutive,
    limit: value.limit,
  };
}

// fallow-ignore-next-line complexity
function parseActions(value: unknown): DaemonActions | null {
  if (!isRecord(value)) return null;
  if (typeof value.canStart !== 'boolean' || typeof value.canRestart !== 'boolean') return null;
  if (typeof value.canUpdate !== 'boolean') return null;
  return {
    canStart: value.canStart,
    canRestart: value.canRestart,
    canUpdate: value.canUpdate,
  };
}

// fallow-ignore-next-line complexity
export function parseDaemonStatusSnapshot(value: unknown): DaemonStatusSnapshot | null {
  if (!isRecord(value)) return null;
  const state = value.state;
  if (!isDaemonState(state)) return null;
  if (typeof value.daemonUrl !== 'string' || typeof value.inAppActions !== 'boolean') return null;
  if (value.daemonUrlIssue !== null && !isDaemonUrlIssue(value.daemonUrlIssue)) return null;
  if (!isNullableString(value.cliVersion) || !isNullableString(value.daemonVersion)) return null;
  if (!isNullableNumber(value.daemonPid) || !isNullableString(value.latestVersion)) return null;
  if (!isNullableString(value.ownerUserId) || !isMachineOwnership(value.machineOwnership)) {
    return null;
  }
  const prerequisites = parsePrerequisiteList(value.prerequisites);
  const failure = value.failure === null ? null : parseFailure(value.failure);
  const restart = parseRestartHistory(value.restart);
  const actions = parseActions(value.actions);
  if (prerequisites === null || restart === null || actions === null) return null;
  if (value.failure !== null && failure === null) return null;
  return {
    state,
    daemonUrl: value.daemonUrl,
    daemonUrlIssue: value.daemonUrlIssue,
    cliVersion: value.cliVersion,
    daemonVersion: value.daemonVersion,
    daemonPid: value.daemonPid,
    latestVersion: value.latestVersion,
    ownerUserId: value.ownerUserId,
    machineOwnership: value.machineOwnership,
    inAppActions: value.inAppActions,
    prerequisites,
    failure,
    restart,
    actions,
  };
}

export function parseDaemonCommandResult(value: unknown): DaemonCommandResult | null {
  if (!isRecord(value)) return null;
  if (typeof value.ok !== 'boolean') return null;
  const snapshot = parseDaemonStatusSnapshot(value.snapshot);
  if (snapshot === null) return null;
  return { ok: value.ok, snapshot };
}

export function parseUserIdMarker(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

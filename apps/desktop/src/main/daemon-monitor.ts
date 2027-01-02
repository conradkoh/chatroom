import {
  actionFailedSnapshot,
  createUnknownDaemonSnapshot,
  deriveDaemonStatus,
  deriveDaemonUrlIssue,
  isHttpDaemonUrl,
  isLocalDaemonHost,
  parseDaemonCommandResult,
  parseDaemonStatusSnapshot,
  parseVersion,
  withProgressState,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonCommandResult,
  DaemonHealthView,
  DaemonStatusFacts,
  DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';

import type { CommandRunner, CommandResult } from './command-runner';
import type { DaemonHealthProbe } from './daemon-health';
import type { ResolvedTools, ToolResolver } from './tool-resolver';
import type { DaemonActionKind } from '../shared/daemon-contract';

export interface SignedInUserReader {
  read(): Promise<string | null>;
}

export interface DaemonMonitor {
  getSnapshot(): DaemonStatusSnapshot;
  subscribe(listener: (snapshot: DaemonStatusSnapshot) => void): () => void;
  detect(daemonUrl: string): Promise<void>;
  start(daemonUrl: string): Promise<void>;
  restart(daemonUrl: string): Promise<void>;
  update(daemonUrl: string): Promise<void>;
}

export type DaemonMonitorDeps = {
  commands: CommandRunner;
  tools: ToolResolver;
  health: DaemonHealthProbe;
  signedInUser: SignedInUserReader;
  platform: NodeJS.Platform;
};

const STATUS_TIMEOUT_MS = 20_000;
const VERSION_TIMEOUT_MS = 5_000;
const ACTION_TIMEOUT_MS: Record<DaemonActionKind, number> = {
  start: 120_000,
  restart: 120_000,
  update: 300_000,
};
const EMPTY_HEALTH: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};

// The marker comes from webapp content, so keep it a plain token before it becomes a CLI
// argument; Windows runs the CLI through a shell.
const OWNER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function envWithPath(pathEnv: string): NodeJS.ProcessEnv {
  return { ...process.env, PATH: pathEnv };
}

function statusArgs(daemonUrl: string, ownerUserId: string | null): string[] {
  const args = ['machine', 'daemon', 'status', '--format', 'json', '--daemon-url', daemonUrl];
  if (ownerUserId !== null) args.push('--owner-user-id', ownerUserId);
  return args;
}

function actionArgs(
  action: DaemonActionKind,
  daemonUrl: string,
  ownerUserId: string | null
): string[] {
  const command =
    action === 'start'
      ? ['machine', 'daemon', 'start', '--background']
      : action === 'restart'
        ? ['machine', 'daemon', 'restart']
        : ['machine', 'daemon', 'update'];
  const args = [...command, '--format', 'json', '--daemon-url', daemonUrl];
  if (ownerUserId !== null) args.push('--owner-user-id', ownerUserId);
  return args;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseSnapshot(stdout: string): DaemonStatusSnapshot | null {
  return parseDaemonStatusSnapshot(parseJson(stdout));
}

function parseCommandResult(stdout: string): DaemonCommandResult | null {
  return parseDaemonCommandResult(parseJson(stdout));
}

function failureDetail(result: CommandResult): string | null {
  return result.exitCode === null ? null : `exit_code=${result.exitCode}`;
}

function actionAllowed(snapshot: DaemonStatusSnapshot, action: DaemonActionKind): boolean {
  if (action === 'start') return snapshot.actions.canStart;
  if (action === 'restart') return snapshot.actions.canRestart;
  return snapshot.actions.canUpdate;
}

/** Desktop CLI client: reads the CLI status snapshot and runs one confirmed action. */
export function createDaemonMonitor(deps: DaemonMonitorDeps): DaemonMonitor {
  const inAppActions = deps.platform === 'darwin' || deps.platform === 'linux';
  const listeners = new Set<(snapshot: DaemonStatusSnapshot) => void>();
  let snapshot = createUnknownDaemonSnapshot('', inAppActions);
  let detectSeq = 0;
  let actionInFlight: DaemonActionKind | null = null;

  const emit = (next: DaemonStatusSnapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener(next);
  };

  const readOwner = async (): Promise<string | null> => {
    try {
      const value = await deps.signedInUser.read();
      if (value === null) return null;
      const trimmed = value.trim();
      return OWNER_ID_PATTERN.test(trimmed) ? trimmed : null;
    } catch {
      return null;
    }
  };

  const probeNodeVersion = async (
    tools: ResolvedTools,
    env: NodeJS.ProcessEnv
  ): Promise<string | null> => {
    if (tools.node === null) return null;
    const result = await deps.commands.run(tools.node, ['--version'], {
      timeoutMs: VERSION_TIMEOUT_MS,
      env,
    });
    return result.exitCode === 0 ? parseVersion(result.stdout) : null;
  };

  const probeNpm = async (tools: ResolvedTools, env: NodeJS.ProcessEnv): Promise<boolean> => {
    if (tools.npm === null) return false;
    const result = await deps.commands.run(tools.npm, ['--version'], {
      timeoutMs: VERSION_TIMEOUT_MS,
      env,
    });
    return result.exitCode === 0;
  };

  const deriveFallbackSnapshot = async (input: {
    daemonUrl: string;
    tools: ResolvedTools;
    ownerUserId: string | null;
    cliVersion: string | null;
    cliSupported: boolean;
  }): Promise<DaemonStatusSnapshot> => {
    const env = envWithPath(input.tools.pathEnv);
    const probeAllowed = isHttpDaemonUrl(input.daemonUrl) && isLocalDaemonHost(input.daemonUrl);
    const [nodeVersion, npmAvailable, health] = await Promise.all([
      probeNodeVersion(input.tools, env),
      probeNpm(input.tools, env),
      probeAllowed ? deps.health.probe(input.daemonUrl) : Promise.resolve(EMPTY_HEALTH),
    ]);
    const facts: DaemonStatusFacts = {
      daemonUrl: input.daemonUrl,
      daemonUrlIssue: deriveDaemonUrlIssue(input.daemonUrl, health),
      inAppActions,
      cliVersion: input.cliVersion,
      cliSupported: input.cliSupported,
      nodeVersion,
      npmAvailable,
      health,
      pidFileLive: false,
      supervisor: null,
      auth: null,
      expectedOwnerUserId: input.ownerUserId,
      latestVersion: null,
    };
    return deriveDaemonStatus(facts);
  };

  // fallow-ignore-next-line complexity
  const detect = async (daemonUrl: string): Promise<void> => {
    if (actionInFlight !== null) return;
    const seq = ++detectSeq;
    const fresh = (): boolean => seq === detectSeq && actionInFlight === null;
    emit(createUnknownDaemonSnapshot(daemonUrl, inAppActions));

    const [tools, ownerUserId] = await Promise.all([deps.tools.resolve(), readOwner()]);
    if (!fresh()) return;

    if (tools.chatroom === null) {
      const next = await deriveFallbackSnapshot({
        daemonUrl,
        tools,
        ownerUserId,
        cliVersion: null,
        cliSupported: false,
      });
      if (fresh()) emit(next);
      return;
    }

    const env = envWithPath(tools.pathEnv);
    const result = await deps.commands.run(tools.chatroom, statusArgs(daemonUrl, ownerUserId), {
      timeoutMs: STATUS_TIMEOUT_MS,
      env,
    });
    if (!fresh()) return;

    if (result.exitCode === 0) {
      const parsed = parseSnapshot(result.stdout);
      if (parsed !== null) {
        emit(parsed);
        return;
      }
    }

    const versionResult = await deps.commands.run(tools.chatroom, ['--version'], {
      timeoutMs: VERSION_TIMEOUT_MS,
      env,
    });
    if (!fresh()) return;
    const cliVersion = versionResult.exitCode === 0 ? parseVersion(versionResult.stdout) : null;
    const next = await deriveFallbackSnapshot({
      daemonUrl,
      tools,
      ownerUserId,
      cliVersion,
      cliSupported: false,
    });
    if (fresh()) emit(next);
  };

  // fallow-ignore-next-line complexity
  const runAction = async (
    action: DaemonActionKind,
    daemonUrl: string,
    progress: 'starting' | 'restarting' | 'updating'
  ): Promise<void> => {
    if (actionInFlight !== null) return;
    const previous = snapshot;
    if (!actionAllowed(previous, action)) return;
    actionInFlight = action;
    detectSeq += 1;
    emit(withProgressState(previous, progress));
    try {
      const [tools, ownerUserId] = await Promise.all([deps.tools.resolve(), readOwner()]);
      if (tools.chatroom === null) {
        emit(actionFailedSnapshot(action, previous, null));
        return;
      }
      const result = await deps.commands.run(
        tools.chatroom,
        actionArgs(action, daemonUrl, ownerUserId),
        { timeoutMs: ACTION_TIMEOUT_MS[action], env: envWithPath(tools.pathEnv) }
      );
      const parsed = parseCommandResult(result.stdout);
      if (parsed !== null) {
        emit(parsed.snapshot);
        return;
      }
      emit(actionFailedSnapshot(action, previous, failureDetail(result)));
    } finally {
      actionInFlight = null;
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    detect,
    start: (daemonUrl) => runAction('start', daemonUrl, 'starting'),
    restart: (daemonUrl) => runAction('restart', daemonUrl, 'restarting'),
    update: (daemonUrl) => runAction('update', daemonUrl, 'updating'),
  };
}

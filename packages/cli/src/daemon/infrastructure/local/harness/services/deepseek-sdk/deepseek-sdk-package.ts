// fallow-ignore-file complexity
/**
 * DeepSeek Harness launcher detection, version gate, and child environment.
 *
 * The daemon never bundles or installs the harness. It detects a user-installed
 * `dsh` launcher on PATH and accepts only the pinned version `0.3.0-rc.4`. The
 * child gets a daemon-managed `DSH_HOME` at mode `0700`, disabled telemetry, and
 * no inherited `DSH_PERMISSION_MODE`. The gateway token and session id reach
 * the child only through the environment while a gateway route is active.
 */

import { execFileSync, execSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessGatewayRouting } from '../../gateway-routing/constants.js';
import {
  DEEPSEEK_GATEWAY_API_KEY_ENV,
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  DEEPSEEK_GATEWAY_SESSION_ENV,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
} from '../../gateway-routing/deepseek-routing.js';
import { DetectionResult } from '../detection-result.js';

export const DEEPSEEK_HARNESS_ID = 'deepseek-sdk';
export const DEEPSEEK_DISPLAY_NAME = 'DeepSeek (SDK)';
export const DEEPSEEK_COMMAND = 'dsh';
export const DEEPSEEK_PINNED_VERSION = '0.3.0-rc.4';

/** Permission preset for a `dsh --profile sdk` session (`DSH_PERMISSION_MODE` or `session/resume`). */
export type DeepseekPermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** Main-room sessions edit the workspace and request approval to widen access. */
export const DEEPSEEK_MAIN_ROOM_PERMISSION_MODE: DeepseekPermissionMode = 'workspace-write';
// fallow-ignore-next-line unused-export
export const DEEPSEEK_NODE_RANGE = '^24.22.3 || >=26.13.1';
const DEEPSEEK_HOME_DIR = 'deepseek-home';
// fallow-ignore-next-line unused-export
export const DEEPSEEK_INSTALL_REMEDY =
  'npm install -g @deepseek-ai/dsh@0.3.0-rc.4 (or python -m pip install deepseek-harness-sdk)';

const HOME_DIR_MODE = 0o700;
const VERSION_PROBE_TIMEOUT_MS = 5000;

export interface DeepseekLaunchInfo {
  /** Path printed by the PATH probe (`which dsh` / `where dsh`). */
  launcher: string;
  /** Symlink-resolved launcher path. */
  realPath: string;
  /** Executable to spawn: `process.execPath` for a JS entry, else the resolved file. */
  command: string;
  /** Arguments that must precede the launcher flags. */
  argsPrefix: string[];
}

export type DshLaunchResolution =
  { status: 'missing' } | ({ status: 'found'; launcher: string } & DeepseekLaunchInfo);

export interface DeepseekDetectionDeps {
  execSync?: typeof execSync;
  execFileSync?: typeof execFileSync;
  env?: NodeJS.ProcessEnv;
}

export interface DeepseekInstallDetection {
  result: DetectionResult;
  launcher?: string;
  version?: string;
  launch?: DeepseekLaunchInfo;
}

interface ExecSyncErrorLike {
  status?: number | undefined;
  stderr?: Buffer | string | null | undefined;
}

function isExecSyncErrorLike(error: unknown): error is ExecSyncErrorLike {
  return error instanceof Error && ('status' in error || 'stderr' in error || 'signal' in error);
}

function isStderrEmpty(stderr: Buffer | string | null | undefined): boolean {
  if (!stderr) return true;
  const text = Buffer.isBuffer(stderr) ? stderr.toString() : stderr;
  return text.trim().length === 0;
}

/** A terminal PATH miss: exit 1 with empty stderr. Any other failure may be transient. */
function isTerminalPathMiss(error: unknown): boolean {
  return isExecSyncErrorLike(error) && error.status === 1 && isStderrEmpty(error.stderr);
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `~/.chatroom/daemon/<machineId>/deepseek-home`. */
export function deepseekHomePath(machineId: string, homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'daemon', machineId, DEEPSEEK_HOME_DIR);
}

/** Create the daemon-managed DSH_HOME and tighten it to owner-only mode. */
export async function ensureDeepseekHome(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true, mode: HOME_DIR_MODE });
  await fs.chmod(path, HOME_DIR_MODE);
}

/** True when `version` satisfies `^24.22.3 || >=26.13.1`. */
// fallow-ignore-next-line unused-export
export function nodeSatisfiesDeclaredRange(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 3);
  if (major < 26) return false;
  if (major === 26) return minor > 13 || (minor === 13 && patch >= 1);
  return true;
}

let nodeRangeWarned = false;

/** Warn once per process when the observed Node version is outside the declared range. */
// fallow-ignore-next-line unused-export
export function warnNodeVersionOnce(version: string = process.versions.node): void {
  if (nodeRangeWarned) return;
  if (nodeSatisfiesDeclaredRange(version)) return;
  nodeRangeWarned = true;
  console.warn(
    `[deepseek-sdk] Node ${version} is outside the declared range ${DEEPSEEK_NODE_RANGE}; dsh still runs, but this version is unsupported.`
  );
}

/** Test-only reset for the once-per-process Node warning latch. */
// fallow-ignore-next-line unused-export
export function resetDeepseekNodeWarningForTests(): void {
  nodeRangeWarned = false;
}

function pathProbeCommand(command: string): string {
  return process.platform === 'win32' ? `where ${command}` : `which ${command}`;
}

/**
 * Resolve a `dsh` launcher from PATH. A JS entry (`lib/bin.js` or a symlink to it)
 * runs under `process.execPath`; a native executable runs directly.
 */
// fallow-ignore-next-line unused-export
export function resolveDshLaunchFromPath(
  execSyncFn: typeof execSync = execSync
): DshLaunchResolution {
  let output: string;
  try {
    const buffer = execSyncFn(pathProbeCommand(DEEPSEEK_COMMAND), {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    output = buffer ? buffer.toString() : '';
  } catch (error) {
    if (isTerminalPathMiss(error)) return { status: 'missing' };
    throw error;
  }
  const launcher = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!launcher) return { status: 'missing' };

  const realPath = realpathSync(launcher);
  const isJsEntry = /\.(?:[cm]?js)$/i.test(realPath);
  return {
    status: 'found',
    launcher,
    realPath,
    command: isJsEntry ? process.execPath : realPath,
    argsPrefix: isJsEntry ? [realPath] : [],
  };
}

/**
 * Probe the PATH launcher and compare `--version` to the pinned version.
 * Missing launcher is `NotInstalled`; a wrong version or probe failure is a
 * `DetectionError` with a remedy.
 */
export async function detectDeepseekInstallation(
  deps: DeepseekDetectionDeps = {}
): Promise<DeepseekInstallDetection> {
  const execSyncFn = deps.execSync ?? execSync;
  const execFileFn = deps.execFileSync ?? execFileSync;
  let resolution: DshLaunchResolution;
  try {
    resolution = resolveDshLaunchFromPath(execSyncFn);
  } catch (error) {
    return {
      result: DetectionResult.DetectionError(`dsh PATH probe failed: ${errorMessageOf(error)}`, 1),
    };
  }
  if (resolution.status === 'missing') {
    return { result: DetectionResult.NotInstalled() };
  }

  // Only the JS entry runs under Node; the Python runtime is a native executable.
  if (resolution.argsPrefix.length > 0) warnNodeVersionOnce(process.versions.node);

  let stdout: string;
  try {
    const buffer = execFileFn(resolution.command, [...resolution.argsPrefix, '--version'], {
      timeout: VERSION_PROBE_TIMEOUT_MS,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: deps.env ?? process.env,
    });
    stdout = buffer ? buffer.toString() : '';
  } catch (error) {
    return {
      result: DetectionResult.DetectionError(
        `dsh --version failed: ${errorMessageOf(error)}. Install the pinned version with: ${DEEPSEEK_INSTALL_REMEDY}.`,
        1
      ),
      launcher: resolution.launcher,
    };
  }

  const version = stdout.trim();
  if (version === DEEPSEEK_PINNED_VERSION) {
    return {
      result: DetectionResult.Installed(),
      launcher: resolution.launcher,
      version,
      launch: {
        launcher: resolution.launcher,
        realPath: resolution.realPath,
        command: resolution.command,
        argsPrefix: resolution.argsPrefix,
      },
    };
  }
  const found = version.length > 0 ? version : 'no version';
  return {
    result: DetectionResult.DetectionError(
      `DeepSeek Harness ${DEEPSEEK_PINNED_VERSION} is required, but dsh reports ${found}. Install the pinned version with: ${DEEPSEEK_INSTALL_REMEDY}.`,
      1
    ),
    launcher: resolution.launcher,
    ...(version.length > 0 ? { version } : {}),
  };
}

/** Resolve the launcher or throw the direct-harness install guard error. */
export async function requireDeepseekLaunch(
  deps: DeepseekDetectionDeps = {}
): Promise<DeepseekLaunchInfo> {
  const detection = await detectDeepseekInstallation(deps);
  if (detection.result._tag === 'Installed' && detection.launch) return detection.launch;
  if (detection.result._tag === 'NotInstalled') {
    throw new Error(
      `deepseek-sdk unavailable: no dsh launcher was found on PATH. Install DeepSeek Harness ${DEEPSEEK_PINNED_VERSION} with: ${DEEPSEEK_INSTALL_REMEDY}.`
    );
  }
  const reason =
    detection.result._tag === 'DetectionError' ? detection.result.reason : 'detection failed';
  throw new Error(`deepseek-sdk unavailable: ${reason}`);
}

/** Flags for `dsh`: the sdk profile and any daemon-managed patch layers. */
export function deepseekLaunchArgs(...patchPaths: (string | undefined)[]): string[] {
  return [
    '--profile',
    'sdk',
    ...patchPaths
      .filter((path): path is string => typeof path === 'string' && path.length > 0)
      .flatMap((path) => ['--patch', path]),
  ];
}

export interface BuildDeepseekChildEnvInput {
  baseEnv: NodeJS.ProcessEnv;
  dshHome: string;
  gatewayRouting?: HarnessGatewayRouting | undefined;
  gatewayPatchPath?: string | undefined;
  gatewayModelsActive: boolean;
  /** Child session id for the patch's x-opencode-session header; required on a gateway route. */
  gatewaySessionId?: string | undefined;
  /** Explicit preset for a main-room child. Omitted deletes inherited DSH_PERMISSION_MODE. */
  permissionMode?: DeepseekPermissionMode | undefined;
}

/**
 * Build the child environment: daemon-managed DSH_HOME, disabled telemetry,
 * an explicit permission mode when given else no inherited value, and gateway
 * variables only while a gateway route is active.
 */
export function buildDeepseekChildEnv(input: BuildDeepseekChildEnvInput): NodeJS.ProcessEnv {
  if (!input.dshHome || input.dshHome.trim().length === 0) {
    throw new Error('DeepSeek child env requires a non-empty DSH_HOME');
  }
  const env: NodeJS.ProcessEnv = { ...input.baseEnv };
  delete env.DSH_HOME;
  delete env.DSH_PERMISSION_MODE;
  if (input.permissionMode !== undefined) env.DSH_PERMISSION_MODE = input.permissionMode;
  env.DSH_HOME = input.dshHome;
  env.DSH_TELEMETRY_MODE = 'DISABLED';

  const gatewayActive =
    input.gatewayModelsActive &&
    input.gatewayRouting !== undefined &&
    input.gatewayPatchPath !== undefined &&
    input.gatewayPatchPath.length > 0;
  const gatewaySessionId = input.gatewaySessionId?.trim() ?? '';
  if (gatewayActive && gatewaySessionId.length === 0) {
    throw new Error('DeepSeek child env requires a gateway session id');
  }
  if (gatewayActive && input.gatewayRouting) {
    env[DEEPSEEK_GATEWAY_TOKEN_ENV] = input.gatewayRouting.token;
    env[DEEPSEEK_GATEWAY_API_KEY_ENV] = DEEPSEEK_GATEWAY_API_KEY_VALUE;
    env[DEEPSEEK_GATEWAY_SESSION_ENV] = gatewaySessionId;
  } else {
    delete env[DEEPSEEK_GATEWAY_TOKEN_ENV];
    delete env[DEEPSEEK_GATEWAY_API_KEY_ENV];
    delete env[DEEPSEEK_GATEWAY_SESSION_ENV];
  }
  return env;
}

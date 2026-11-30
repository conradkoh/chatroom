/**
 * `daemon.breakoutEnsure` / `daemon.breakoutStop`.
 *
 * Every side effect arrives as a port, so the handlers are plain orchestration: the command dispatch
 * wires them to the runtime registry, Docker and the agent process manager. Neither handler throws:
 * an unexpected error is reported as a `failed` runtime report, so a redelivered command is never
 * left half-provisioned without a record.
 */

import {
  BREAKOUT_PROVIDERS,
  breakoutContainerName,
} from '@workspace/backend/src/domain/entities/breakout-room.js';
import type {
  BreakoutRuntimeReport,
  WriteBreakoutRuntimeReportResult,
} from '@workspace/backend/src/domain/usecase/breakout/breakout-runtime-report.js';

import type { BreakoutCredentials } from '../../../infrastructure/breakout/breakout-credential-store.js';
import type {
  BreakoutContainerSpec,
  BreakoutProvisioningStep,
  EnsureBreakoutContainerResult,
  ManagedBreakoutContainer,
} from '../../infrastructure/local/breakout/breakout-container-runtime.js';
import {
  breakoutErrorCode,
  type BreakoutRuntimeErrorCode,
} from '../../infrastructure/local/breakout/breakout-errors.js';
import type { BreakoutRuntimeSpec } from '../../infrastructure/local/breakout/breakout-runtime-registry.js';
import type { DockerDetection } from '../../infrastructure/local/breakout/docker-detection.js';
import type { SeedBreakoutWorkspaceResult } from '../../infrastructure/local/breakout/workspace-seeder.js';

export type { BreakoutRuntimeReport };
export type BreakoutRuntimeReportResult = WriteBreakoutRuntimeReportResult;

export interface BreakoutEnsureDeps {
  getRoomSpec(chatroomId: string): Promise<BreakoutRuntimeSpec | null>;
  detect(): Promise<DockerDetection>;
  /** Every provider credential stored for this Convex URL; the room's harness picks one per turn. */
  getCredentials(): Promise<BreakoutCredentials>;
  seedWorkspace(input: {
    sourceWorkingDir: string;
    targetDir: string;
    chatroomId: string;
  }): Promise<SeedBreakoutWorkspaceResult>;
  ensureContainer(
    spec: BreakoutContainerSpec,
    onStep: (step: BreakoutProvisioningStep) => void
  ): Promise<EnsureBreakoutContainerResult>;
  ensureSession(chatroomId: string): Promise<{ sessionId: string; generation: number }>;
  writeReport(report: BreakoutRuntimeReport): Promise<BreakoutRuntimeReportResult>;
  stopContainer(containerName: string): Promise<void>;
  listContainers(): Promise<ManagedBreakoutContainer[]>;
  imageRef: string;
  workspaceDir(chatroomId: string): string;
  homeVolume(chatroomId: string): string;
  machineId: string;
  convexUrl: string;
  hostUid: number;
  hostGid: number;
  runningCap: number;
  log?(message: string): void;
}

export interface BreakoutStopDeps {
  stopAgents(chatroomId: string): Promise<void>;
  stopContainer(containerName: string): Promise<void>;
  clearSession(chatroomId: string): Promise<void>;
  writeReport(report: BreakoutRuntimeReport): Promise<BreakoutRuntimeReportResult>;
  log?(message: string): void;
}

type Refusal = { code: BreakoutRuntimeErrorCode; message: string };
type Provisioned =
  { ok: true; workingDir: string; containerName: string } | ({ ok: false } & Refusal);

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The only ports a report needs; both handlers' deps satisfy it. */
type ReportPort = Pick<BreakoutStopDeps, 'writeReport' | 'log'>;

/** A report must never fail the command: a Convex hiccup is logged and treated as not applied. */
async function reportSafely(
  deps: ReportPort,
  report: BreakoutRuntimeReport
): Promise<BreakoutRuntimeReportResult> {
  try {
    return await deps.writeReport(report);
  } catch (error) {
    deps.log?.(`[breakout] report ${report.kind} failed: ${describeError(error)}`);
    return { ignored: true, reason: 'not_found' };
  }
}

/** The `running` report is the write that leaves `provisioning`; a transient failure retries once. */
const RUNNING_REPORT_ATTEMPTS = 2;

/**
 * Writes one report, retrying on a thrown write. `reportSafely` swallows a transport error into
 * `not_found`, and a room whose `running` report is lost stays `provisioning` until the next
 * ensure, so this one report gets a bounded retry. A persistent outage is still logged and
 * returns `not_found` (unchanged behaviour).
 */
async function reportWithRetry(
  deps: ReportPort,
  report: BreakoutRuntimeReport,
  attempts: number
): Promise<BreakoutRuntimeReportResult> {
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    try {
      return await deps.writeReport(report);
    } catch (error) {
      deps.log?.(
        `[breakout] report ${report.kind} failed (attempt ${attempt}/${attempts}): ${describeError(error)}`
      );
    }
  }
  // The final attempt is `reportSafely`: its failure is logged and becomes `not_found`.
  return reportSafely(deps, report);
}

/** Runs one teardown step; a failure is logged so the remaining steps still run. */
async function attempt(
  deps: { log?(message: string): void },
  label: string,
  step: () => Promise<void>
): Promise<void> {
  try {
    await step();
  } catch (error) {
    deps.log?.(`[breakout] ${label} failed: ${describeError(error)}`);
  }
}

function dockerNotReadyMessage(detection: DockerDetection): string {
  return detection._tag === 'EngineDown'
    ? `Docker is installed but its engine is not reachable: ${detection.reason}`
    : `Docker is not ready (${detection._tag}).`;
}

/** A room this machine may provision: known to the backend and not retired. */
function isProvisionableRoom(spec: BreakoutRuntimeSpec | null): spec is BreakoutRuntimeSpec {
  return spec !== null && spec.lifecycle !== 'retired';
}

/**
 * The room's spec when this command may provision it. A retired or unknown room is a silent no-op
 * (retire owns its own stop), and an older command never touches a newer generation.
 */
async function loadLiveSpec(
  deps: BreakoutEnsureDeps,
  chatroomId: string,
  generation: number
): Promise<BreakoutRuntimeSpec | null> {
  const spec = await deps.getRoomSpec(chatroomId);
  if (!isProvisionableRoom(spec)) return null;
  if (generation < spec.generation) {
    deps.log?.(
      `[breakout] ignoring stale ensure for ${chatroomId} (gen ${generation} < ${spec.generation})`
    );
    return null;
  }
  return spec;
}

/** Local cap: the backend caps creates, this caps ensures (restarts after a daemon restart). */
async function runningOtherRooms(deps: BreakoutEnsureDeps, chatroomId: string): Promise<number> {
  const containers = await deps.listContainers();
  return containers.filter((container) => container.running && container.chatroomId !== chatroomId)
    .length;
}

/** The first reason this machine cannot provision the room now, or null when it can. */
async function admissionRefusal(
  deps: BreakoutEnsureDeps,
  chatroomId: string
): Promise<Refusal | null> {
  const detection = await deps.detect();
  if (detection._tag !== 'Ready') {
    return { code: 'BREAKOUT_DOCKER_NOT_READY', message: dockerNotReadyMessage(detection) };
  }
  const credentials = await deps.getCredentials();
  if (!BREAKOUT_PROVIDERS.some((provider) => credentials[provider] !== undefined)) {
    return {
      code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
      message:
        'No breakout credential is stored for this machine. Run `chatroom machine breakout-credential set` (add `--provider opencode` for OpenCode and Pi).',
    };
  }
  const running = await runningOtherRooms(deps, chatroomId);
  if (running >= deps.runningCap) {
    return {
      code: 'BREAKOUT_RUNNING_CAP_REACHED',
      message: `This machine already runs ${running} breakout rooms (cap ${deps.runningCap}).`,
    };
  }
  return null;
}

/** Seed, container, then session, in that order. A session refusal throws and is reported by the caller. */
async function provisionRoom(
  deps: BreakoutEnsureDeps,
  spec: BreakoutRuntimeSpec
): Promise<Provisioned> {
  await reportSafely(deps, { kind: 'progress', step: 'seeding' });
  const workingDir = deps.workspaceDir(spec.chatroomId);
  const seeded = await deps.seedWorkspace({
    sourceWorkingDir: spec.seed.workingDir,
    targetDir: workingDir,
    chatroomId: spec.chatroomId,
  });
  if (!seeded.ok) return { ok: false, code: seeded.code, message: seeded.message };

  const containerName = spec.containerName || breakoutContainerName(spec.chatroomId);
  const ensure = await deps.ensureContainer(
    {
      chatroomId: spec.chatroomId,
      containerName,
      imageRef: deps.imageRef,
      hostWorkspaceDir: workingDir,
      homeVolume: deps.homeVolume(spec.chatroomId),
      machineId: deps.machineId,
      convexUrl: deps.convexUrl,
      hostUid: deps.hostUid,
      hostGid: deps.hostGid,
    },
    (step) => {
      void reportSafely(deps, { kind: 'progress', step });
    }
  );
  if (!ensure.ok) return { ok: false, code: ensure.code, message: ensure.message };

  await deps.ensureSession(spec.chatroomId);
  return { ok: true, workingDir, containerName };
}

/**
 * Reports the room running. A room retired while it was provisioning loses: its container, which this
 * command just started, is stopped. The history stays.
 */
async function reportRunning(
  deps: BreakoutEnsureDeps,
  provisioned: { workingDir: string; containerName: string }
): Promise<void> {
  const report = await reportWithRetry(
    deps,
    {
      kind: 'running',
      workingDir: provisioned.workingDir,
      imageRef: deps.imageRef,
    },
    RUNNING_REPORT_ATTEMPTS
  );
  if (report.ignored && report.reason === 'retired') {
    await deps.stopContainer(provisioned.containerName);
  }
}

/** Admission (Docker, credential, cap) and then provisioning; the first refusal is the outcome. */
async function admitAndProvision(
  deps: BreakoutEnsureDeps,
  spec: BreakoutRuntimeSpec
): Promise<Provisioned> {
  const refusal = await admissionRefusal(deps, spec.chatroomId);
  if (refusal) return { ok: false, ...refusal };
  return provisionRoom(deps, spec);
}

export async function handleBreakoutEnsure(
  deps: BreakoutEnsureDeps,
  input: { chatroomId: string; generation: number }
): Promise<void> {
  const fail = async (code: string, message: string): Promise<void> => {
    deps.log?.(`[breakout] ensure ${input.chatroomId} failed: ${code}: ${message}`);
    await reportSafely(deps, { kind: 'failed', code, message });
  };

  try {
    const spec = await loadLiveSpec(deps, input.chatroomId, input.generation);
    if (!spec) return;

    const outcome = await admitAndProvision(deps, spec);
    if (!outcome.ok) return await fail(outcome.code, outcome.message);

    await reportRunning(deps, outcome);
  } catch (error) {
    await fail(breakoutErrorCode(error, 'BREAKOUT_CONTAINER_START_FAILED'), describeError(error));
  }
}

export async function handleBreakoutStop(
  deps: BreakoutStopDeps,
  input: { chatroomId: string }
): Promise<void> {
  const containerName = breakoutContainerName(input.chatroomId);
  await attempt(deps, `stop agents ${input.chatroomId}`, () => deps.stopAgents(input.chatroomId));
  await attempt(deps, `stop container ${containerName}`, () => deps.stopContainer(containerName));
  await attempt(deps, `clear session ${input.chatroomId}`, () =>
    deps.clearSession(input.chatroomId)
  );
  await reportSafely(deps, { kind: 'stopped' });
}

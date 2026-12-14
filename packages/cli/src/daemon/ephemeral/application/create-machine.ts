/**
 * Create one ephemeral machine.
 *
 * Order is the security contract:
 *
 * 1. The image must be available and the backend URL must map. A host without
 *    the exact image pulls it first. A bad URL fails before the token read and
 *    before any host file.
 * 2. The host reads the GitHub token with a bounded `gh auth token` call. A
 *    missing token is one warning, not a failure. When the copy carries a
 *    repository and the read succeeds, the copy names the host `gh` as its
 *    HTTPS credential helper. A failed write is one warning.
 * 3. The stable fleet id is persisted, then Docker creates the container.
 *    Docker accepts a missing bind source at create time.
 * 4. The host mints one machine credential for the new id. A mint failure
 *    removes the container and never starts it.
 * 5. Every host credential file is written in place at the exact mount
 *    source. Docker would create a *directory* at a missing source on start,
 *    so `start` is allowed only after every path is a regular file.
 * 6. The daemon polls the probe until the chatroom CLI in the machine answers
 *    with the matching probe credential, then waits until the machine
 *    registers.
 *
 * A failure after create stops and removes the Docker container, removes every
 * host credential file, and revokes the backend credential.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';

import type { EphemeralCredentialWarning } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

import { getConvexUrl } from '../../../infrastructure/convex/client.js';
import { planContainerConvexUrl } from '../../../infrastructure/convex/container-url.js';
import {
  credentialsEqual,
  prepareAuthCredentialPath,
  prepareCredentialPath,
  prepareGitHubTokenPath,
  revokeAuthCredential,
  revokeCredential,
  revokeGitHubToken,
  writeAuthCredential,
  writeGitHubToken,
  writePreparedCredential,
} from '../credentials/credential-store.js';
import { readHostGitHubToken } from '../credentials/github-token.js';
import type { GitHubTokenRead } from '../credentials/github-token.js';
import type { CreateDeps } from '../deps.js';
import {
  AUTH_CREDENTIAL_MOUNT_PATH,
  CONTAINER_ENV,
  CREDENTIAL_MOUNT_PATH,
  GITHUB_TOKEN_MOUNT_PATH,
  WORKSPACE_MOUNT_PATH,
} from '../paths.js';
import { parseProbeResponse } from '../probe/probe-protocol.js';
import { shortIdOf } from '../protocol.js';
import type { CreateView } from '../protocol.js';
import { waitForRegistration, REGISTRATION_TIMEOUT_MS } from './wait-for-registration.js';
import { FleetCauseError, imagePullFailure } from '../runtime/errors.js';
import type { ContainerRuntime } from '../runtime/runtime-port.js';
import { ensureFleetId, updateFleetState } from '../state/state-store.js';
import type { MachineRecord } from '../state/state-store.js';
import type { GitMetadataOutcome, WorkspaceCommand } from '../workspace/workspace-copy.js';
import {
  copyWorkspace,
  detectGitAvailable,
  writeGitHubCredentialHelper,
} from '../workspace/workspace-copy.js';

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

/**
 * Probe errors that a cold start can report before the credential mount is
 * visible inside the machine. The create path retries these until the
 * handshake deadline. Any other probe error is a rejection.
 */
const TRANSIENT_PROBE_ERRORS: ReadonlySet<string> = new Set(['credential-unreadable']);

/** The milestones a create reports to an optional progress consumer. */
export type CreateMilestone =
  | 'credentials-preparing'
  | 'workspace-copied'
  | 'image-ready'
  | 'container-created'
  | 'credentials-delivered'
  | 'container-started'
  | 'channel-open'
  | 'registered';

export interface CreateProgressDetail {
  /** The full runtime id, available after the container exists. */
  runtimeId?: string;
  /** The selected directory inside a successfully copied workspace. */
  workingDir?: string;
}

export interface CreateMachineOptions {
  handshakeTimeoutMs?: number;
  registrationTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Override the host backend URL. Defaults to `getConvexUrl()`. */
  convexUrl?: string;
  /** Copy this host directory into `targetDir` before any Docker work. */
  fromDir?: { sourceDir: string; targetDir: string };
  /** Container path for the copied workspace. Defaults to `/workspace`. */
  workspaceTarget?: string;
  /** The ephemeral chatroom that owns the copied workspace, for delete cleanup. */
  ephemeralChatroomId?: string;
  /** Override the git probe. Defaults to probing `git --version`. */
  gitAvailable?: boolean;
  /** Test-only command runner for the copy's local git settings. */
  workspaceRun?: WorkspaceCommand;
  /** Report one create milestone. A throw is a warning; it never fails a create. */
  onProgress?: (milestone: CreateMilestone, detail?: CreateProgressDetail) => Promise<void> | void;
}

/**
 * Report one milestone. Progress is diagnostic only: a throwing consumer logs
 * one warning and the create continues.
 */
async function reportProgress(
  onProgress: CreateMachineOptions['onProgress'],
  warn: ((message: string) => void) | undefined,
  milestone: CreateMilestone,
  detail?: CreateProgressDetail
): Promise<void> {
  if (onProgress === undefined) return;
  try {
    await onProgress(milestone, detail);
  } catch (error) {
    warn?.(`Progress report failed at ${milestone}: ${(error as Error).message}`);
  }
}

async function assertRegularFile(path: string, label: string): Promise<void> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(path);
  } catch {
    throw new FleetCauseError(
      'state-unreadable',
      `The ${label} is missing before the ephemeral machine starts.`,
      ['Retry the create. If it fails again, check the fleet directory.']
    );
  }
  if (!stat.isFile()) {
    throw new FleetCauseError(
      'state-unreadable',
      `The ${label} is not a regular file before the ephemeral machine starts.`,
      ['Remove the path and retry the create.']
    );
  }
}

/** Remove every host credential file. A missing file is not an error. */
async function removeHostCredentials(
  probeCredentialId: string,
  authCredentialId: string,
  githubTokenId: string,
  homeDir: string | undefined,
  convexUrl: string | undefined
): Promise<void> {
  await revokeCredential(probeCredentialId, homeDir, convexUrl).catch(() => undefined);
  await revokeAuthCredential(authCredentialId, homeDir, convexUrl).catch(() => undefined);
  await revokeGitHubToken(githubTokenId, homeDir, convexUrl).catch(() => undefined);
}

export interface CreateRollbackInput {
  runtime: ContainerRuntime;
  machineId: string;
  probeCredentialId: string;
  authCredentialId: string;
  githubTokenId: string;
  homeDir?: string;
  convexUrl?: string;
  credentialClient: CreateDeps['credentialClient'];
  warn?: (message: string) => void;
}

/** Remove the container, every host file and the backend credential. */
// fallow-ignore-next-line complexity
async function rollback(input: CreateRollbackInput): Promise<void> {
  try {
    await input.runtime.stop(input.machineId);
  } catch {
    // The Docker container may never have started.
  }
  try {
    await input.runtime.remove(input.machineId);
  } catch {
    // Best effort: the original failure is the cause the caller reports.
  }
  await removeHostCredentials(
    input.probeCredentialId,
    input.authCredentialId,
    input.githubTokenId,
    input.homeDir,
    input.convexUrl
  );
  try {
    await input.credentialClient.revoke(shortIdOf(input.machineId));
  } catch (error) {
    input.warn?.(
      `Could not revoke the machine credential for ${shortIdOf(input.machineId)}: ${(error as Error).message}`
    );
  }
}

// fallow-ignore-next-line complexity
async function waitForHandshake(
  runtime: ContainerRuntime,
  machineId: string,
  credential: string,
  warnings: string[],
  options: {
    handshakeTimeoutMs: number;
    pollIntervalMs: number;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
  }
): Promise<void> {
  const deadline = options.now() + options.handshakeTimeoutMs;

  for (;;) {
    try {
      const { stdout } = await runtime.execProbe(machineId);
      const response = parseProbeResponse(stdout);
      if (response.error !== undefined) {
        if (!TRANSIENT_PROBE_ERRORS.has(response.error)) {
          throw new FleetCauseError(
            'rejected-handshake',
            `The probe in the ephemeral machine reported: ${response.error}`,
            ['Delete the ephemeral machine and create a new one.']
          );
        }
        const warning = `The probe in the ephemeral machine reported: ${response.error}`;
        if (!warnings.includes(warning)) warnings.push(warning);
      } else if (response.pong === true && credentialsEqual(response.credential, credential)) {
        return;
      } else if (
        response.credential !== undefined &&
        !credentialsEqual(response.credential, credential)
      ) {
        throw new FleetCauseError(
          'rejected-handshake',
          'The ephemeral machine answered with a different credential.',
          ['Delete the ephemeral machine and create a new one.']
        );
      }
    } catch (error) {
      if (error instanceof FleetCauseError && error.cause === 'rejected-handshake') throw error;
      warnings.push((error as Error).message);
    }

    if (options.now() >= deadline) {
      throw new FleetCauseError(
        'handshake-timeout',
        'The chatroom CLI in the ephemeral machine did not answer in time.',
        ['Run: chatroom ephemeral machine ping --machine-id=<id>', 'Check the fleet log.']
      );
    }
    await options.sleep(options.pollIntervalMs);
  }
}

/**
 * Read the host GitHub token. A throw inside the reader is a missing token,
 * never a failed create: the machine must still start without GitHub access.
 */
async function readGitHubToken(deps: CreateDeps): Promise<GitHubTokenRead> {
  const reader = deps.githubTokenReader ?? readHostGitHubToken;
  try {
    return await reader();
  } catch {
    return { token: null, reason: 'the GitHub token read failed', code: 'gh-check-failed' };
  }
}

/**
 * Pull one image reference. A cause from the adapter passes through; any other
 * rejection becomes `image-pull-failed`.
 */
async function pullImage(runtime: ContainerRuntime, ref: string): Promise<void> {
  try {
    await runtime.pull(ref);
  } catch (error) {
    if (error instanceof FleetCauseError) throw error;
    throw imagePullFailure(ref, 'Docker did not finish the download.');
  }
}

/**
 * Make the image available locally.
 *
 * A host without the exact reference pulls it once, then checks again. An image
 * that is still absent fails as `image-missing`. The pull is step 2 work: it
 * runs before the backend URL map, the token read and any credential file.
 */
async function ensureImage(runtime: ContainerRuntime, ref: string): Promise<void> {
  if (await runtime.imageExists(ref)) return;
  await pullImage(runtime, ref);
  if (!(await runtime.imageExists(ref))) {
    throw new FleetCauseError(
      'image-missing',
      `The fleet image is not present after the download: ${ref}`,
      ['Retry the create.', 'For an offline build, run: pnpm --filter chatroom-cli ephemeral:image']
    );
  }
}

/** Create one ephemeral machine and return its view after registration. */
// fallow-ignore-next-line complexity
export async function createMachine(
  deps: CreateDeps,
  input: { image: string; type: 'docker' },
  overrides: CreateMachineOptions = {}
): Promise<CreateView> {
  const options = {
    handshakeTimeoutMs: overrides.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
    registrationTimeoutMs: overrides.registrationTimeoutMs ?? REGISTRATION_TIMEOUT_MS,
    pollIntervalMs: overrides.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    sleep: overrides.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: overrides.now ?? (() => Date.now()),
    convexUrl: overrides.convexUrl ?? deps.convexUrl ?? getConvexUrl(),
  };
  const workspaceTarget = overrides.workspaceTarget ?? WORKSPACE_MOUNT_PATH;

  await reportProgress(overrides.onProgress, deps.warn, 'credentials-preparing');

  let gitMetadata: GitMetadataOutcome = 'absent';
  let copyNotices: string[] = [];
  if (overrides.fromDir !== undefined) {
    const gitAvailable = overrides.gitAvailable ?? (await detectGitAvailable());
    const copied = await copyWorkspace({
      sourceDir: overrides.fromDir.sourceDir,
      targetDir: overrides.fromDir.targetDir,
      gitAvailable,
    });
    if (!copied.ok) {
      throw new FleetCauseError(copied.cause, copied.detail, [
        'Check the parent workspace on this host, then retry the create.',
      ]);
    }
    gitMetadata = copied.gitMetadata;
    copyNotices = copied.notices;
    await reportProgress(overrides.onProgress, deps.warn, 'workspace-copied', {
      workingDir: copied.workingDir,
    });
  }

  await ensureImage(deps.runtime, input.image);

  // Map the backend URL before any other work. An invalid URL must fail create
  // before the token read, the state write or any credential file.
  const containerUrl = planContainerConvexUrl(options.convexUrl).containerUrl;
  await reportProgress(overrides.onProgress, deps.warn, 'image-ready');

  const warnings: string[] = [...copyNotices];
  // A skipped repository is not a setup warning code, so it stays a host
  // diagnostic: the child works, but no repository travelled with it.
  if (gitMetadata === 'skipped-pointer' || gitMetadata === 'skipped-worktree') {
    warnings.push(
      'The copied workspace has no repository: the parent uses a .git file or an external work tree.'
    );
  }
  const githubToken = await readGitHubToken(deps);
  if (githubToken.token === null) {
    warnings.push(`No GitHub token was passed to the ephemeral machine: ${githubToken.reason}.`);
  }

  // The copy authenticates HTTPS through the host `gh`, so the helper is written
  // only when the copy carries a repository and the host has a token. A failed
  // write never fails the create: a machine without private access is usable.
  let helperApplied: boolean | undefined;
  if (githubToken.token !== null && overrides.fromDir !== undefined && gitMetadata === 'copied') {
    helperApplied = await writeGitHubCredentialHelper({
      targetDir: overrides.fromDir.targetDir,
      ...(overrides.workspaceRun === undefined ? {} : { run: overrides.workspaceRun }),
    });
    if (!helperApplied) warnings.push('The copied workspace has no GitHub credential helper.');
  }

  // One warning, one priority: a skipped repository first, then a failed token
  // read, then a helper write that did not apply. A failed write maps to the
  // existing check code, so the row explains why the first private fetch fails.
  const credentialWarning: EphemeralCredentialWarning | undefined =
    gitMetadata === 'skipped-no-git'
      ? 'git-missing'
      : githubToken.token === null
        ? githubToken.code
        : helperApplied === false
          ? 'gh-check-failed'
          : undefined;

  const fleetId = await ensureFleetId(deps.homeDir, deps.convexUrl);
  const probeCredentialId = randomUUID();
  const authCredentialId = randomUUID();
  const githubTokenId = randomUUID();
  let probeHostPath: string;
  let authHostPath: string;
  let githubHostPath: string | undefined;
  try {
    probeHostPath = await prepareCredentialPath(probeCredentialId, deps.homeDir, deps.convexUrl);
    authHostPath = await prepareAuthCredentialPath(authCredentialId, deps.homeDir, deps.convexUrl);
    if (githubToken.token !== null) {
      githubHostPath = await prepareGitHubTokenPath(githubTokenId, deps.homeDir, deps.convexUrl);
    }
  } catch (error) {
    await removeHostCredentials(
      probeCredentialId,
      authCredentialId,
      githubTokenId,
      deps.homeDir,
      deps.convexUrl
    );
    throw new FleetCauseError(
      'state-unreadable',
      `Cannot prepare the credential files: ${(error as Error).message}`,
      ['Check the fleet directory and retry the create.']
    );
  }

  const createdAt = new Date();

  let id: string;
  try {
    ({ id } = await deps.runtime.create({
      image: input.image,
      fleetId,
      credential: { hostPath: probeHostPath, target: CREDENTIAL_MOUNT_PATH },
      authCredential: { hostPath: authHostPath, target: AUTH_CREDENTIAL_MOUNT_PATH },
      ...(githubHostPath === undefined
        ? {}
        : { githubToken: { hostPath: githubHostPath, target: GITHUB_TOKEN_MOUNT_PATH } }),
      ...(overrides.fromDir === undefined
        ? {}
        : {
            workspace: {
              hostPath: overrides.fromDir.targetDir,
              target: workspaceTarget,
            },
          }),
      env: {
        [CONTAINER_ENV.convexUrl]: containerUrl,
        [CONTAINER_ENV.image]: input.image,
        [CONTAINER_ENV.createdAt]: String(createdAt.getTime()),
        [CONTAINER_ENV.credentialFile]: AUTH_CREDENTIAL_MOUNT_PATH,
        ...(githubHostPath === undefined
          ? {}
          : { [CONTAINER_ENV.githubTokenFile]: GITHUB_TOKEN_MOUNT_PATH }),
      },
    }));
  } catch (error) {
    await removeHostCredentials(
      probeCredentialId,
      authCredentialId,
      githubTokenId,
      deps.homeDir,
      deps.convexUrl
    );
    throw error;
  }

  const machineId = shortIdOf(id);
  await reportProgress(overrides.onProgress, deps.warn, 'container-created', { runtimeId: id });
  const rollbackInput: CreateRollbackInput = {
    runtime: deps.runtime,
    machineId: id,
    probeCredentialId,
    authCredentialId,
    githubTokenId,
    credentialClient: deps.credentialClient,
    ...(deps.homeDir === undefined ? {} : { homeDir: deps.homeDir }),
    ...(deps.convexUrl === undefined ? {} : { convexUrl: deps.convexUrl }),
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
  };
  let probeCredential = '';

  try {
    const minted = await deps.credentialClient.mint({ machineId });

    try {
      probeCredential = await writePreparedCredential(
        probeCredentialId,
        deps.homeDir,
        deps.convexUrl
      );
      await writeAuthCredential(authCredentialId, minted.credential, deps.homeDir, deps.convexUrl);
      await assertRegularFile(probeHostPath, 'probe credential file');
      await assertRegularFile(authHostPath, 'machine credential file');
      if (githubToken.token !== null && githubHostPath !== undefined) {
        await writeGitHubToken(githubTokenId, githubToken.token, deps.homeDir, deps.convexUrl);
        await assertRegularFile(githubHostPath, 'GitHub token file');
      }
    } catch (error) {
      if (error instanceof FleetCauseError) throw error;
      throw new FleetCauseError(
        'state-unreadable',
        `Cannot write a credential file: ${(error as Error).message}`,
        ['Check the fleet directory and retry the create.']
      );
    }

    await reportProgress(overrides.onProgress, deps.warn, 'credentials-delivered');
    await deps.runtime.start(id);
    await reportProgress(overrides.onProgress, deps.warn, 'container-started');
    await waitForHandshake(deps.runtime, id, probeCredential, warnings, options);
    await reportProgress(overrides.onProgress, deps.warn, 'channel-open');

    try {
      await waitForRegistration(deps.registrationProbe, machineId, {
        timeoutMs: options.registrationTimeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        now: options.now,
        sleep: options.sleep,
      });
    } catch (error) {
      let failure =
        error instanceof FleetCauseError
          ? error
          : new FleetCauseError(
              'registration-timeout',
              'The ephemeral machine did not register in time.',
              ['Run: chatroom ephemeral machine list', 'Check the fleet log.']
            );
      if (failure.cause === 'registration-timeout') {
        const [session, exists] = await Promise.all([
          deps.credentialClient.validateHostSession().catch(() => 'unknown' as const),
          deps.registrationProbe.machineExists(machineId).catch(() => true),
        ]);
        if (session === 'revoked' || !exists) {
          failure = new FleetCauseError(
            'credential-revoked',
            'The machine credential was revoked during setup.',
            ['Start a new machine request.']
          );
        }
      }
      throw failure;
    }
    await reportProgress(overrides.onProgress, deps.warn, 'registered');
  } catch (error) {
    // One warning sink: the outer catch reports every collected warning once,
    // however the create failed.
    for (const warning of warnings) deps.warn?.(warning);
    await rollback(rollbackInput);
    throw error;
  }

  const record: MachineRecord = {
    id,
    type: 'docker',
    image: input.image,
    createdAt: createdAt.toISOString(),
    recordedState: 'running',
    recordedAt: new Date().toISOString(),
    credentialId: probeCredentialId,
    authCredentialId,
    ...(githubToken.token === null ? {} : { githubTokenId }),
    ...(overrides.ephemeralChatroomId === undefined
      ? {}
      : { ephemeralChatroomId: overrides.ephemeralChatroomId }),
  };

  try {
    await updateFleetState(
      (state) => {
        state.machines[id] = record;
        return state;
      },
      deps.homeDir,
      deps.convexUrl
    );
  } catch (error) {
    await rollback(rollbackInput);
    if (error instanceof FleetCauseError) throw error;
    throw new FleetCauseError(
      'state-unreadable',
      `Cannot write the fleet state: ${(error as Error).message}`,
      ['Check the fleet directory and retry the create.']
    );
  }

  for (const warning of warnings) deps.warn?.(warning);

  return {
    machineId,
    runtimeId: id,
    type: 'docker',
    state: 'running',
    image: input.image,
    createdAt: createdAt.toISOString(),
    ...(credentialWarning === undefined ? {} : { credentialWarning }),
  };
}

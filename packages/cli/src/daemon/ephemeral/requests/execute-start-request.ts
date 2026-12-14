/**
 * Run one claimed start request through the shared create core.
 *
 * The executor binds a claim to exactly one `createMachine` call and one
 * terminal report. It never re-implements a step: the progress callback maps
 * the create core's milestones, and the error mapper names the cause.
 *
 * When the claim carries an ephemeral setup, the create copies the parent
 * workspace into a per-chatroom host folder and the machine mounts that folder
 * read-write. The copy is reported to the setup row before the six machine
 * steps run. Any failure removes the folder, so a retry starts clean. The one
 * setup warning a successful create reports is written before the terminal
 * completion, so the row can show it in the same phase.
 *
 * A progress write that fails three times is a warning. Progress never fails a
 * create: the machine work already happened, and the lease sweep is the
 * backstop for a terminal write that cannot be delivered.
 */

import type {
  EphemeralStartStepId,
  EphemeralCredentialWarning,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';

import type { Id } from '../../../api.js';
import { createMachine } from '../application/create-machine.js';
import type { CreateDeps } from '../deps.js';
import { WORKSPACE_MOUNT_PATH, workspaceDirForChatroom } from '../paths.js';
import { shortIdOf } from '../protocol.js';
import type { CreateView } from '../protocol.js';
import { categoryFor, defaultFailureFor } from './error-category.js';
import { transitionsFor } from './progress-mapper.js';
import type { StepTransition } from './progress-mapper.js';
import type {
  ClaimedStartSetup,
  EphemeralStartRequestId,
  StartRequestClient,
} from './start-request-client.js';
import { FleetCauseError } from '../runtime/errors.js';
import { removeWorkspaceDir } from '../workspace/workspace-copy.js';

/** How many times one progress write is retried before it is warned. */
const PROGRESS_WRITE_ATTEMPTS = 3;

export interface ExecuteStartRequestInput {
  requestId: EphemeralStartRequestId;
  deps: CreateDeps;
  client: StartRequestClient;
  image: string;
  /** Present when the request belongs to an ephemeral chatroom setup. */
  setup?: ClaimedStartSetup;
  warn?: (message: string) => void;
}

/** Where the host copy comes from, where it goes, and the chatroom that owns it. */
interface WorkspaceCopyPlan {
  chatroomId: Id<'chatroom_rooms'>;
  sourceDir: string;
  targetDir: string;
}

/** Run one write up to `PROGRESS_WRITE_ATTEMPTS` times. Reports the last error; never throws. */
async function writeWithRetries(
  write: () => Promise<void>,
  onExhausted: (lastError: unknown) => void
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < PROGRESS_WRITE_ATTEMPTS; attempt += 1) {
    try {
      await write();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  onExhausted(lastError);
}

/** Report one step, retrying a transient backend failure. Never throws. */
async function reportWithRetry(
  client: StartRequestClient,
  input: {
    requestId: EphemeralStartRequestId;
    step: EphemeralStartStepId;
    state: 'running' | 'succeeded';
    machineId?: string;
  },
  warn: ((message: string) => void) | undefined
): Promise<void> {
  await writeWithRetries(
    () => client.reportStep(input),
    (lastError) =>
      warn?.(
        `Could not report step ${input.step} for start request ${input.requestId}: ${(lastError as Error).message}`
      )
  );
}

/** Report one mapped transition and track the active step for the error map. */
async function reportTransition(
  client: StartRequestClient,
  requestId: EphemeralStartRequestId,
  transition: StepTransition,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  await reportWithRetry(
    client,
    {
      requestId,
      step: transition.step,
      state: transition.state,
      ...(transition.machineId === undefined ? {} : { machineId: transition.machineId }),
    },
    warn
  );
}

/** Report the workspace copy, retrying a transient backend failure. */
async function reportCopy(
  client: StartRequestClient,
  plan: WorkspaceCopyPlan,
  workingDir: string,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  await writeWithRetries(
    () => client.markWorkspaceCopied({ chatroomId: plan.chatroomId, workingDir }),
    (lastError) =>
      warn?.(
        `Could not report the workspace copy for ${plan.chatroomId}: ${(lastError as Error).message}`
      )
  );
}

/** Report the one setup warning, retrying a transient backend failure. Never throws. */
async function reportCredentialWarning(
  client: StartRequestClient,
  chatroomId: Id<'chatroom_rooms'>,
  warning: EphemeralCredentialWarning,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  await writeWithRetries(
    () => client.reportCredentialWarning({ chatroomId, warning }),
    (lastError) =>
      warn?.(
        `Could not report the credential warning for ${chatroomId}: ${(lastError as Error).message}`
      )
  );
}

/** Remove the copied workspace after a failed attempt. */
async function discardCopy(
  setup: ClaimedStartSetup,
  deps: CreateDeps,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  try {
    await removeWorkspaceDir(setup.chatroomId, deps.homeDir, deps.convexUrl);
  } catch (error) {
    warn?.(
      `Could not remove the copied workspace for ${setup.chatroomId}: ${(error as Error).message}`
    );
  }
}

/** Run one claimed request and write exactly one terminal outcome. */
// fallow-ignore-next-line complexity
export async function executeStartRequest(input: ExecuteStartRequestInput): Promise<void> {
  const warn = input.warn ?? input.deps.warn;
  const setup = input.setup;
  const copyPlan: WorkspaceCopyPlan | null =
    setup === undefined
      ? null
      : {
          chatroomId: setup.chatroomId,
          sourceDir: setup.sourceWorkingDir,
          targetDir: workspaceDirForChatroom(
            setup.chatroomId,
            input.deps.homeDir,
            input.deps.convexUrl
          ),
        };
  let activeStep: EphemeralStartStepId = 'prepare-image';

  let view: CreateView;
  try {
    view = await createMachine(
      input.deps,
      { image: input.image, type: 'docker' },
      {
        ...(copyPlan === null
          ? {}
          : {
              fromDir: {
                sourceDir: copyPlan.sourceDir,
                targetDir: copyPlan.targetDir,
              },
              workspaceTarget: WORKSPACE_MOUNT_PATH,
              ephemeralChatroomId: copyPlan.chatroomId,
            }),
        // fallow-ignore-next-line complexity
        onProgress: async (milestone, detail) => {
          if (milestone === 'workspace-copied' && copyPlan !== null) {
            if (detail?.workingDir === undefined) {
              warn?.(
                `Could not report the workspace copy for ${copyPlan.chatroomId}: missing working directory`
              );
              return;
            }
            await reportCopy(input.client, copyPlan, detail.workingDir, warn);
            return;
          }
          const machineId =
            detail?.runtimeId === undefined ? undefined : shortIdOf(detail.runtimeId);
          for (const transition of transitionsFor(milestone, machineId)) {
            activeStep = transition.step;
            await reportTransition(input.client, input.requestId, transition, warn);
          }
        },
      }
    );
  } catch (error) {
    if (setup !== undefined) await discardCopy(setup, input.deps, warn);
    const failure =
      error instanceof FleetCauseError
        ? categoryFor({ cause: error.cause, activeStep })
        : defaultFailureFor(activeStep);
    warn?.(
      `Start request ${input.requestId} failed at ${failure.failedStep ?? failure.errorCategory}: ${(error as Error).message}`
    );
    await input.client.complete({
      requestId: input.requestId,
      status: 'failed',
      errorCategory: failure.errorCategory,
      ...(failure.failedStep === undefined ? {} : { failedStep: failure.failedStep }),
    });
    return;
  }

  // The warning is a fact about the host, so it is written before the terminal
  // completion. A failed write is one warning; the request still completes.
  if (setup !== undefined && view.credentialWarning !== undefined) {
    await reportCredentialWarning(input.client, setup.chatroomId, view.credentialWarning, warn);
  }

  await input.client.complete({
    requestId: input.requestId,
    status: 'ready',
    machineId: view.machineId,
  });
}

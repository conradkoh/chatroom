import { getErrorMessage } from '../../utils/convex-error.js';
import type {
  ClaimedStopCommand,
  CommandInboundEvent,
} from '../domain/entities/claimed-machine-command.js';
import { startMachineCommandInbox } from '../inbound/command-inbox/machine-command-inbox.js';
import type { InboundSourceDeps, PendingRowHandler } from '../inbound/contract.js';
import { createInboundHandlerSlot, type InboundHandlerSlot } from '../inbound/handler-slot.js';
import { startAgenticQueryPromptSubscriber } from '../inbound/pending-rows/agentic-query-prompt.js';
import { startAgenticQuerySessionSubscriber } from '../inbound/pending-rows/agentic-query-session.js';
import { startCommandRunSubscriber } from '../inbound/pending-rows/command-run.js';
import { startFileContentRequestSubscriber } from '../inbound/pending-rows/file-content-request.js';
import { startFileTreeReleaseRequestSubscriber } from '../inbound/pending-rows/file-tree-release-request.js';
import { startFileTreeRequestSubscriber } from '../inbound/pending-rows/file-tree-request.js';
import { startFileWriteRequestSubscriber } from '../inbound/pending-rows/file-write-request.js';
import { startGitRequestSubscriber } from '../inbound/pending-rows/git-request.js';
import type { WorkspaceMembershipFeed } from '../inbound/state-feed/workspace-membership-feed.js';

/** Composition-root-owned slots for the pending-row drain handlers the runtime sets later. */
export interface PendingRowHandlerSlots {
  gitRequest: InboundHandlerSlot<void>;
  fileTreeRequest: InboundHandlerSlot<void>;
  fileTreeRelease: InboundHandlerSlot<void>;
  fileContentRequest: InboundHandlerSlot<void>;
  fileWriteRequest: InboundHandlerSlot<void>;
  agenticQuerySession: InboundHandlerSlot<void>;
  agenticQueryPrompt: InboundHandlerSlot<void>;
}

export function createPendingRowHandlerSlots(): PendingRowHandlerSlots {
  return {
    gitRequest: createInboundHandlerSlot<void>(),
    fileTreeRequest: createInboundHandlerSlot<void>(),
    fileTreeRelease: createInboundHandlerSlot<void>(),
    fileContentRequest: createInboundHandlerSlot<void>(),
    fileWriteRequest: createInboundHandlerSlot<void>(),
    agenticQuerySession: createInboundHandlerSlot<void>(),
    agenticQueryPrompt: createInboundHandlerSlot<void>(),
  };
}

export type InboundRegistryDeps = InboundSourceDeps & {
  /** Registered working dirs, shared with `WorkspaceService`; one watch serves both. */
  workspaceMembershipFeed: WorkspaceMembershipFeed;
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>;
  pendingRowSlots: PendingRowHandlerSlots;
  onAgentStopCommand?: ((command: ClaimedStopCommand) => Promise<void>) | undefined;
};

export type InboundRegistryHandle = { stopAll(): Promise<void> };

/**
 * Adapts a pending-row slot to the drain handler a source calls. A source stays silent until the
 * runtime sets the slot handler; a handler failure is logged once and never raised.
 */
function drainFromSlot(name: string, slot: InboundHandlerSlot<void>): PendingRowHandler {
  return async () => {
    if (!slot.readiness.isReady()) return;
    try {
      await slot.dispatch(undefined);
    } catch (error: unknown) {
      console.warn(`[daemon] inbound ${name} handler failed: ${getErrorMessage(error)}`);
    }
  };
}

export function startAllInboundSources(deps: InboundRegistryDeps): InboundRegistryHandle {
  const gitRequest = startGitRequestSubscriber(
    deps,
    deps.workspaceMembershipFeed,
    drainFromSlot('git-request', deps.pendingRowSlots.gitRequest)
  );

  const machineCommands = startMachineCommandInbox(
    deps,
    deps.commandHandlerSlot.readiness,
    async (claimed) => {
      if (claimed.type === 'agent.stop') {
        if (!deps.onAgentStopCommand) {
          throw new Error(`agent.stop handler is not wired; ${claimed.commandId} not run`);
        }
        await deps.onAgentStopCommand(claimed);
        return;
      }
      await deps.commandHandlerSlot.dispatch({
        type: 'command.received',
        commandId: claimed.commandId,
        claimedCommand: claimed,
      });
    }
  );
  const commandRun = startCommandRunSubscriber(deps, (signal) => {
    void deps.commandHandlerSlot.dispatch(signal).catch((error: unknown) => {
      console.warn(`[daemon] inbound event ${signal.type} failed: ${getErrorMessage(error)}`);
    });
  });
  const fileTree = startFileTreeRequestSubscriber(
    deps,
    drainFromSlot('file-tree-request', deps.pendingRowSlots.fileTreeRequest)
  );
  const fileTreeRelease = startFileTreeReleaseRequestSubscriber(
    deps,
    drainFromSlot('file-tree-release', deps.pendingRowSlots.fileTreeRelease)
  );
  const fileContent = startFileContentRequestSubscriber(
    deps,
    drainFromSlot('file-content-request', deps.pendingRowSlots.fileContentRequest)
  );
  const fileWrite = startFileWriteRequestSubscriber(
    deps,
    drainFromSlot('file-write-request', deps.pendingRowSlots.fileWriteRequest)
  );
  const agenticQuerySession = startAgenticQuerySessionSubscriber(
    deps,
    drainFromSlot('agentic-query-session', deps.pendingRowSlots.agenticQuerySession)
  );
  const agenticQueryPrompt = startAgenticQueryPromptSubscriber(
    deps,
    drainFromSlot('agentic-query-prompt', deps.pendingRowSlots.agenticQueryPrompt)
  );

  return {
    async stopAll() {
      await Promise.all([
        machineCommands.stop(),
        commandRun.stop(),
        gitRequest.stop(),
        fileTree.stop(),
        fileTreeRelease.stop(),
        fileContent.stop(),
        fileWrite.stop(),
        agenticQuerySession.stop(),
        agenticQueryPrompt.stop(),
      ]);
    },
  };
}

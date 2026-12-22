import { routeInboundEvent, type EventRouterDeps } from './event-router.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import type { InboundEvent } from '../domain/entities/inbound-event.js';
import type { CommandInboundEvent } from '../domain/usecase/handle-command-inbound.js';
import {
  startMachineCommandInbox,
  type ClaimedStopCommand,
} from '../inbound/command-inbox/machine-command-inbox.js';
import type { InboundHandlerSlot } from '../inbound/handler-slot.js';
import type { ConvexSubscriberDeps } from '../infrastructure/convex/subscriber-deps.js';
import { startAgenticQueryPromptSubscriber } from '../infrastructure/convex/subscribers/agentic-query-prompt.js';
import { startAgenticQuerySessionSubscriber } from '../infrastructure/convex/subscribers/agentic-query-session.js';
import { startCommandRunSubscriber } from '../infrastructure/convex/subscribers/command-run.js';
import { startFileContentRequestSubscriber } from '../infrastructure/convex/subscribers/file-content-request.js';
import { startFileTreeReleaseRequestSubscriber } from '../infrastructure/convex/subscribers/file-tree-release-request.js';
import { startFileTreeRequestSubscriber } from '../infrastructure/convex/subscribers/file-tree-request.js';
import { startFileWriteRequestSubscriber } from '../infrastructure/convex/subscribers/file-write-request.js';
import { startGitRequestSubscriber } from '../infrastructure/convex/subscribers/git-request.js';

export type SubscriberRegistryDeps = ConvexSubscriberDeps & {
  router: EventRouterDeps;
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>;
  onAgentStopCommand?: ((command: ClaimedStopCommand) => Promise<void>) | undefined;
};

export type SubscriberRegistryHandle = { stopAll(): Promise<void> };

export function startAllSubscribers(deps: SubscriberRegistryDeps): SubscriberRegistryHandle {
  const onEvent = (event: InboundEvent): void => {
    void routeInboundEvent(deps.router, event).catch((error: unknown) => {
      console.warn(`[daemon] inbound event ${event.type} failed: ${getErrorMessage(error)}`);
    });
  };

  const gitRequest = startGitRequestSubscriber(deps, onEvent);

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
  const commandRun = startCommandRunSubscriber(deps, onEvent);
  const fileTree = startFileTreeRequestSubscriber(deps, onEvent);
  const fileTreeRelease = startFileTreeReleaseRequestSubscriber(deps, onEvent);
  const fileContent = startFileContentRequestSubscriber(deps, onEvent);
  const fileWrite = startFileWriteRequestSubscriber(deps, onEvent);
  const agenticQuerySession = startAgenticQuerySessionSubscriber(deps, onEvent);
  const agenticQueryPrompt = startAgenticQueryPromptSubscriber(deps, onEvent);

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

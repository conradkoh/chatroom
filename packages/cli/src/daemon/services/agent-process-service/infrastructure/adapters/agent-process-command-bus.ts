import type {
  AgentProcessManagerCommand,
  AgentProcessManagerExecutionPort,
  RestartAgentInput,
} from '../../service/agent-process-manager-service.js';
import {
  assertStartSucceeded,
  assertStopSucceeded,
} from '../../service/operation-result-assertions.js';
import type { AgentProcessCommandBus } from '../../service/ports/agent-process-command-bus.js';
import type { AgentProcessOperationResult } from '../../service/ports/agent-process-lifecycle.js';
import type { AgentProcessNotifier } from '../../service/ports/agent-process-notifier.js';
import {
  CommandQueueConsumer,
  createCommandQueue,
  type CommandQueueConsumerOptions,
  type ReceivedCommandMessage,
} from '../components/command-queue/index.js';

export interface AgentProcessCommandBusDependencies {
  readonly execution: AgentProcessManagerExecutionPort;
  readonly restartAgent?: ((input: RestartAgentInput) => Promise<void>) | undefined;
  readonly notifier: AgentProcessNotifier<AgentProcessManagerCommand, AgentProcessOperationResult>;
  readonly consumer?: CommandQueueConsumerOptions | undefined;
}

/** Infrastructure adapter that backs the application command bus with FIFO polling. */
export function createAgentProcessCommandBus(
  deps: AgentProcessCommandBusDependencies
): AgentProcessCommandBus {
  const queue = createCommandQueue<AgentProcessManagerCommand>();
  const consumer = new CommandQueueConsumer<
    AgentProcessManagerCommand,
    AgentProcessOperationResult
  >({
    queue,
    notifier: deps.notifier,
    ...deps.consumer,
    // fallow-ignore-next-line complexity
    dispatch: async (message: ReceivedCommandMessage<AgentProcessManagerCommand>) => {
      const { type, input } = message.body;
      switch (type) {
        case 'start': {
          const result = await deps.execution.ensureRunning(input);
          assertStartSucceeded(result);
          return result;
        }
        case 'stop': {
          const result = await deps.execution.stop(input);
          assertStopSucceeded(result);
          return result;
        }
        case 'restart':
          if (!deps.restartAgent)
            throw new Error('Agent process manager restart execution is not wired yet');
          await deps.restartAgent(input);
          return undefined;
      }
    },
  });

  return {
    send: async (input) => {
      await queue.sendMessage(input);
    },
    purge: async (input) => queue.purge(input),
    start: () => consumer.start(),
    stop: () => consumer.stop(),
    debugSnapshot: () => queue.debugSnapshot?.() ?? [],
  };
}

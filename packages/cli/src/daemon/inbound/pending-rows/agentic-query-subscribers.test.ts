import type { ConvexClient } from 'convex/browser';
import { describe, expect, it, vi } from 'vitest';

import { startAgenticQueryPromptSubscriber } from './agentic-query-prompt.js';
import { startAgenticQuerySessionSubscriber } from './agentic-query-session.js';

/**
 * Fake Convex client. Each `onUpdate` records its update and error callbacks, so the test drives
 * one source through the Convex port.
 */
function createMockWsClient() {
  const updateCallbacks: ((result: unknown) => void)[] = [];
  const errorCallbacks: ((error: unknown) => void)[] = [];
  const unsubscribe = vi.fn();
  const wsClient = {
    onUpdate: vi.fn(
      (
        _query: unknown,
        _args: unknown,
        onUpdate: (result: unknown) => void,
        onError: (error: unknown) => void
      ) => {
        updateCallbacks.push(onUpdate);
        errorCallbacks.push(onError);
        return unsubscribe;
      }
    ),
  } as unknown as ConvexClient;

  return {
    wsClient,
    unsubscribe,
    emitUpdate: (result: unknown) => {
      for (const callback of updateCallbacks) callback(result);
    },
    emitError: (error: unknown) => {
      for (const callback of errorCallbacks) callback(error);
    },
  };
}

const deps = (wsClient: ConvexClient) => ({
  wsClient,
  sessionId: 'session-test',
  machineId: 'machine-test',
});

describe('agentic-query prompt subscriber', () => {
  it('drains once per distinct run id in a batch', async () => {
    const mock = createMockWsClient();
    const onDrain = vi.fn(async () => {});

    const handle = startAgenticQueryPromptSubscriber(deps(mock.wsClient), onDrain);
    mock.emitUpdate({
      messages: [{ runId: 'run-1' }, { runId: 'run-1' }, { runId: 'run-2' }],
    });
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('drains again when a later batch repeats a run id', async () => {
    const mock = createMockWsClient();
    const onDrain = vi.fn(async () => {});
    const batch = { messages: [{ runId: 'run-1' }] };

    const handle = startAgenticQueryPromptSubscriber(deps(mock.wsClient), onDrain);
    mock.emitUpdate(batch);
    mock.emitUpdate(batch);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('ignores an empty batch and malformed message rows', async () => {
    const mock = createMockWsClient();
    const onDrain = vi.fn(async () => {});

    const handle = startAgenticQueryPromptSubscriber(deps(mock.wsClient), onDrain);
    mock.emitUpdate(null);
    mock.emitUpdate({ messages: [] });
    mock.emitUpdate({ messages: [null, 'bad'] });
    await handle.stop();

    expect(onDrain).not.toHaveBeenCalled();
  });

  it('names the source in one subscription error warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mock = createMockWsClient();

    const handle = startAgenticQueryPromptSubscriber(deps(mock.wsClient), async () => {});
    mock.emitError(new Error('boom'));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[inbound:agentic-query-prompt] subscription error: boom');
    warn.mockRestore();
    await handle.stop();
  });

  it('unsubscribes when stopped', async () => {
    const mock = createMockWsClient();

    const handle = startAgenticQueryPromptSubscriber(deps(mock.wsClient), async () => {});
    await handle.stop();

    expect(mock.unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('agentic-query session subscriber', () => {
  it('drains once per distinct run id across repeated snapshots', async () => {
    const mock = createMockWsClient();
    const onDrain = vi.fn(async () => {});

    const handle = startAgenticQuerySessionSubscriber(deps(mock.wsClient), onDrain);
    mock.emitUpdate([{ runId: 'run-1' }, { runId: 'run-1' }]);
    mock.emitUpdate([{ runId: 'run-1' }]);
    mock.emitUpdate([{ runId: 'run-1' }, { runId: 'run-2' }]);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('ignores an empty snapshot and malformed session rows', async () => {
    const mock = createMockWsClient();
    const onDrain = vi.fn(async () => {});

    const handle = startAgenticQuerySessionSubscriber(deps(mock.wsClient), onDrain);
    mock.emitUpdate(null);
    mock.emitUpdate([]);
    mock.emitUpdate([null, { notARun: true }]);
    await handle.stop();

    expect(onDrain).not.toHaveBeenCalled();
  });

  it('names the source in one subscription error warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mock = createMockWsClient();

    const handle = startAgenticQuerySessionSubscriber(deps(mock.wsClient), async () => {});
    mock.emitError(new Error('boom'));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[inbound:agentic-query-session] subscription error: boom');
    warn.mockRestore();
    await handle.stop();
  });

  it('unsubscribes when stopped', async () => {
    const mock = createMockWsClient();

    const handle = startAgenticQuerySessionSubscriber(deps(mock.wsClient), async () => {});
    await handle.stop();

    expect(mock.unsubscribe).toHaveBeenCalledOnce();
  });
});

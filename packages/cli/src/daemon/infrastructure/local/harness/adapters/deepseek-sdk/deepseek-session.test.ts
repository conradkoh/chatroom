import { PassThrough, type Readable, type Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  DeepseekSdkSession,
  type DeepseekSessionCallbacks,
  type DeepseekTurnSettlement,
} from './deepseek-session.js';
import type { OpenCodeSessionId } from '../../../../../domain/entities/harness-session.js';
import type { DeepseekRoute } from '../../services/deepseek-sdk/deepseek-model-catalog.js';
import {
  DeepseekRpcClient,
  type DeepseekChildLike,
} from '../../services/deepseek-sdk/deepseek-rpc-client.js';

const SESSION_ID = 'session-1' as OpenCodeSessionId;
const DIRECT_ROUTE: DeepseekRoute = { provider: 'deepseek-official', model: 'deepseek-flash' };

class SessionPeer implements DeepseekChildLike {
  readonly stdin: Writable = new PassThrough();
  readonly stdout: Readable = new PassThrough();
  readonly stderr: Readable = new PassThrough();
  readonly pid = 5150;
  readonly events: string[] = [];
  readonly kill = vi.fn((signal?: NodeJS.Signals) => {
    this.events.push(`kill:${signal ?? 'SIGTERM'}`);
    return true;
  });
  autoRespondPrompt = true;

  private readonly exitListeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] =
    [];
  private readonly errorListeners: ((error: Error) => void)[] = [];
  private readonly frameQueue: Record<string, unknown>[] = [];
  private readonly frameWaiters: ((frame: Record<string, unknown>) => void)[] = [];
  private inputBuffer = '';

  constructor() {
    const originalEnd = this.stdin.end.bind(this.stdin);
    this.stdin.end = ((...args: Parameters<Writable['end']>) => {
      this.events.push('stdin:end');
      return originalEnd(...args);
    }) as Writable['end'];
    (this.stdin as PassThrough).on('data', (chunk: Buffer | string) => {
      this.inputBuffer += chunk.toString();
      let newline = this.inputBuffer.indexOf('\n');
      while (newline !== -1) {
        const line = this.inputBuffer.slice(0, newline).trim();
        this.inputBuffer = this.inputBuffer.slice(newline + 1);
        newline = this.inputBuffer.indexOf('\n');
        if (!line) continue;
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const waiter = this.frameWaiters.shift();
        if (waiter) waiter(frame);
        else this.frameQueue.push(frame);
        if (
          this.autoRespondPrompt &&
          frame.method === 'session/prompt' &&
          typeof frame.id === 'number'
        ) {
          this.respond(frame.id, { messageId: 'msg-user' });
        }
      }
    });
  }

  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(
    event: 'exit' | 'error',
    listener:
      ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void)
  ): unknown {
    if (event === 'exit') {
      this.exitListeners.push(
        listener as (code: number | null, signal: NodeJS.Signals | null) => void
      );
    } else {
      this.errorListeners.push(listener as (error: Error) => void);
    }
    return this;
  }

  nextFrame(timeoutMs = 2000): Promise<Record<string, unknown>> {
    const queued = this.frameQueue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const waiter = (frame: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(frame);
      };
      const timer = setTimeout(() => {
        const index = this.frameWaiters.indexOf(waiter);
        if (index !== -1) this.frameWaiters.splice(index, 1);
        reject(new Error('timed out waiting for frame'));
      }, timeoutMs);
      this.frameWaiters.push(waiter);
    });
  }

  send(frame: unknown): void {
    (this.stdout as PassThrough).write(`${JSON.stringify(frame)}\n`);
  }

  respond(id: number, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  emitAssistantMessage(sessionId: string, messageId: string, content: unknown[]): void {
    this.notify('session.event', {
      sessionId,
      event: {
        type: 'assistant/message',
        seq: 1,
        time: 1,
        data: {
          turn: 1,
          step: 1,
          message: { id: messageId, role: 'assistant', content },
          stream: [],
        },
      },
    });
  }

  emitTurnEnd(sessionId: string, reason: unknown): void {
    this.notify('session.event', {
      sessionId,
      event: { type: 'turn/end', seq: 2, time: 2, data: { turn: 1, reason } },
    });
  }

  emitStatus(sessionId: string, status: 'idle' | 'running'): void {
    this.notify('session.status', { sessionId, status });
  }

  emitSystemMessage(sessionId: string, message: unknown): void {
    this.notify('session.event', {
      sessionId,
      event: { type: 'system/message', seq: 3, time: 3, data: { turn: 1, step: 1, message } },
    });
  }

  emitToolCall(sessionId: string, data: Record<string, unknown>): void {
    this.notify('session.event', {
      sessionId,
      event: { type: 'tool/call', seq: 4, time: 4, data: { turn: 1, step: 1, ...data } },
    });
  }

  emitToolResult(sessionId: string): void {
    this.notify('session.event', {
      sessionId,
      event: { type: 'tool/result', seq: 5, time: 5, data: { turn: 1, step: 1 } },
    });
  }

  emitExitWithSignal(code: number | null, signal: NodeJS.Signals | null): void {
    this.events.push('process:exit');
    for (const listener of [...this.exitListeners]) listener(code, signal);
  }

  emitExit(code: number | null = 0): void {
    this.events.push('process:exit');
    for (const listener of [...this.exitListeners]) listener(code, null);
  }
}

function createSession(options?: {
  route?: DeepseekRoute;
  promptTimeoutMs?: number;
  callbacks?: DeepseekSessionCallbacks;
}): {
  peer: SessionPeer;
  session: DeepseekSdkSession;
  events: { type: string; payload: unknown }[];
  onClose: ReturnType<typeof vi.fn>;
} {
  const peer = new SessionPeer();
  const client = new DeepseekRpcClient(peer, {
    disposeEofGraceMs: 5,
    disposeGraceMs: 5,
    shutdownTimeoutMs: 20,
  });
  client.start();
  const onClose = vi.fn();
  const session = new DeepseekSdkSession({
    opencodeSessionId: SESSION_ID,
    sessionTitle: 'Initial title',
    route: options?.route ?? DIRECT_ROUTE,
    client,
    onClose,
    promptTimeoutMs: options?.promptTimeoutMs,
    callbacks: options?.callbacks,
  });
  const events: { type: string; payload: unknown }[] = [];
  session.onEvent((event) => events.push({ type: event.type, payload: event.payload }));
  return { peer, session, events, onClose };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('DeepseekSdkSession prompt and events', () => {
  it('sends session/prompt with text blocks, maps assistant blocks to deltas, and emits one session.idle', async () => {
    const { peer, session, events } = createSession();

    const pending = session.prompt({
      agent: 'builder',
      parts: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'world' },
      ],
    });
    const frame = await peer.nextFrame();
    expect(frame).toMatchObject({
      method: 'session/prompt',
      params: {
        sessionId: SESSION_ID,
        contentBlocks: [{ type: 'text', text: 'hello\nworld' }],
      },
    });

    peer.emitStatus(SESSION_ID, 'running');
    peer.emitAssistantMessage(SESSION_ID, 'msg-assistant-1', [
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'Hello ' },
      { type: 'text', text: '' },
      { type: 'image', data: 'ignored' },
      { type: 'text', text: 'world' },
    ]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');

    await pending;
    await flush();

    expect(events).toEqual([
      {
        type: 'message.part.delta',
        payload: { messageID: 'msg-assistant-1', delta: 'thinking', partType: 'reasoning' },
      },
      {
        type: 'message.part.delta',
        payload: { messageID: 'msg-assistant-1', delta: 'Hello ', partType: 'text' },
      },
      {
        type: 'message.part.delta',
        payload: { messageID: 'msg-assistant-1', delta: 'world', partType: 'text' },
      },
      { type: 'session.idle', payload: {} },
    ]);
  });

  it('resolves when session.status idle arrives before turn/end', async () => {
    const { peer, session, events } = createSession();
    let settled = false;
    const pending = session
      .prompt({ agent: 'builder', parts: [{ type: 'text', text: 'idle first' }] })
      .finally(() => {
        settled = true;
      });
    await peer.nextFrame();

    peer.emitStatus(SESSION_ID, 'idle');
    await sleep(20);
    // Idle alone does not settle the prompt; a success turn/end is still required.
    expect(settled).toBe(false);
    expect(events).toEqual([]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    await pending;
    expect(events.filter((event) => event.type === 'session.idle')).toHaveLength(1);
  });

  it('treats max-tokens as a successful turn', async () => {
    const { peer, session, events } = createSession();
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'max' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'max-tokens' });
    peer.emitStatus(SESSION_ID, 'idle');
    await pending;
    expect(events.some((event) => event.type === 'session.idle')).toBe(true);
  });

  it.each([
    [
      { kind: 'error', error: { message: 'Provider exploded', code: 'PROVIDER_ERROR' } },
      'DeepSeek turn failed: Provider exploded',
    ],
    [{ kind: 'aborted', reason: { kind: 'user' } }, 'DeepSeek turn was aborted.'],
    [{ kind: 'blocked' }, 'DeepSeek turn was blocked.'],
    [{ kind: 'interrupted' }, 'DeepSeek turn was interrupted.'],
  ] as const)(
    'rejects a failed turn %j with a clear error and emits no session.idle',
    async (reason, expectedMessage) => {
      const { peer, session, events } = createSession();
      const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'boom' }] });
      await peer.nextFrame();

      peer.emitTurnEnd(SESSION_ID, reason);
      peer.emitStatus(SESSION_ID, 'idle');

      await expect(pending).rejects.toThrow(expectedMessage);
      await flush();
      expect(events.some((event) => event.type === 'session.idle')).toBe(false);
    }
  );

  it('allows a later prompt after a failed turn resets on idle', async () => {
    const { peer, session, events } = createSession();
    const failed = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'one' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'blocked' });
    peer.emitStatus(SESSION_ID, 'idle');
    await expect(failed).rejects.toThrow('DeepSeek turn was blocked.');

    const second = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'two' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await second;
    expect(events.filter((event) => event.type === 'session.idle')).toHaveLength(1);
  });

  it('ignores events and statuses for other session ids, including subagent children', async () => {
    const { peer, session, events } = createSession();
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'mine' }] });
    await peer.nextFrame();

    peer.emitAssistantMessage('subagent-child', 'foreign-msg', [
      { type: 'text', text: 'not mine' },
    ]);
    peer.emitTurnEnd('subagent-child', { kind: 'completed' });
    peer.emitStatus('subagent-child', 'idle');
    peer.emitAssistantMessage('other-session', 'other-msg', [{ type: 'text', text: 'nope' }]);
    await flush();
    expect(events).toEqual([]);

    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await pending;
    expect(events).toEqual([{ type: 'session.idle', payload: {} }]);
  });

  it('accepts a matching route override and refuses a different route before any wire call', async () => {
    const { peer, session } = createSession({ route: DIRECT_ROUTE });

    const matching = session.prompt({
      agent: 'builder',
      model: { providerID: 'deepseek-official', modelID: 'deepseek-flash' },
      parts: [{ type: 'text', text: 'match' }],
    });
    const frame = await peer.nextFrame();
    expect(frame.method).toBe('session/prompt');
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await matching;

    await expect(
      session.prompt({
        agent: 'builder',
        model: { providerID: 'deepseek-official', modelID: 'deepseek-flash[thinking=bogus]' },
        parts: [{ type: 'text', text: 'malformed' }],
      })
    ).rejects.toThrow(
      'unsupported variant params for model "deepseek-official/deepseek-flash": thinking=bogus'
    );
    await expect(
      session.prompt({
        agent: 'builder',
        model: { providerID: 'deepseek-official', modelID: 'deepseek-v4-pro' },
        parts: [{ type: 'text', text: 'different' }],
      })
    ).rejects.toThrow(
      'DeepSeek fixes the model and reasoning level when a session starts; start a new session to change it'
    );
    await expect(
      session.prompt({
        agent: 'builder',
        model: { providerID: 'deepseek-official', modelID: 'deepseek-flash[thinking=high]' },
        parts: [{ type: 'text', text: 'different level' }],
      })
    ).rejects.toThrow(
      'DeepSeek fixes the model and reasoning level when a session starts; start a new session to change it'
    );
    await expect(peer.nextFrame(50)).rejects.toThrow('timed out waiting for frame');

    // input.system, input.tools, and input.agent are ignored.
    const third = session.prompt({
      agent: 'planner',
      system: 'ignored system prompt',
      tools: { bash: false },
      parts: [{ type: 'text', text: 'ignored overrides' }],
    });
    const thirdFrame = await peer.nextFrame();
    expect(thirdFrame.params).toEqual({
      sessionId: SESSION_ID,
      contentBlocks: [{ type: 'text', text: 'ignored overrides' }],
    });
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await third;
  });

  it('requires an exact route match when the session started with a reasoning level', async () => {
    const { peer, session } = createSession({
      route: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    });
    await expect(
      session.prompt({
        agent: 'builder',
        model: { providerID: 'deepseek-official', modelID: 'deepseek-flash' },
        parts: [{ type: 'text', text: 'missing level' }],
      })
    ).rejects.toThrow(
      'DeepSeek fixes the model and reasoning level when a session starts; start a new session to change it'
    );
    await expect(peer.nextFrame(50)).rejects.toThrow('timed out waiting for frame');

    const matching = session.prompt({
      agent: 'builder',
      model: { providerID: 'deepseek-official', modelID: 'deepseek-flash[thinking=high]' },
      parts: [{ type: 'text', text: 'with level' }],
    });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await matching;
  });

  it('rejects an empty prompt without a wire call', async () => {
    const { peer, session } = createSession();
    await expect(session.prompt({ agent: 'builder', parts: [] })).rejects.toThrow(
      'DeepSeek prompt text is empty'
    );
    await expect(
      session.prompt({ agent: 'builder', parts: [{ type: 'text', text: '   ' }] })
    ).rejects.toThrow('DeepSeek prompt text is empty');
    await expect(peer.nextFrame(50)).rejects.toThrow('timed out waiting for frame');
  });
});

describe('DeepseekSdkSession lifecycle', () => {
  it('rejects an in-flight prompt when the process exits and emits no session.idle', async () => {
    const { peer, session, events } = createSession();
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'doomed' }] });
    await peer.nextFrame();

    peer.emitExit(1);
    await expect(pending).rejects.toThrow('DeepSeek process exited before the turn completed');
    expect(events.some((event) => event.type === 'session.idle')).toBe(false);
  });

  it('rejects an in-flight prompt on timeout', async () => {
    const { peer, session } = createSession({ promptTimeoutMs: 20 });
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'slow' }] });
    await peer.nextFrame();
    await expect(pending).rejects.toThrow('DeepSeek prompt timed out');
  });

  it('close() is idempotent, rejects in-flight prompts, shuts down the process, and notifies onClose once', async () => {
    const { peer, session, onClose } = createSession();
    const pending = session.prompt({
      agent: 'builder',
      parts: [{ type: 'text', text: 'closing' }],
    });
    const pendingError = pending.catch((error: unknown) => error);
    await peer.nextFrame();

    peer.autoRespondPrompt = false;
    const closing = session.close();
    const shutdownFrame = await peer.nextFrame();
    expect(shutdownFrame).toMatchObject({ method: 'shutdown' });
    peer.respond(Number(shutdownFrame.id), {});
    await closing;
    expect((await pendingError) as Error).toMatchObject({ message: 'DeepSeek session closed' });

    await session.close();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith(SESSION_ID);
    expect(peer.events).toContain('stdin:end');
    expect(peer.kill).toHaveBeenCalledWith('SIGTERM');
    expect(peer.kill).toHaveBeenCalledWith('SIGKILL');

    await expect(
      session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'after close' }] })
    ).rejects.toThrow('DeepSeek session is closed');
  });

  it('updates the cached title with setTitle without emitting session.updated', async () => {
    const { session, events } = createSession();
    expect(session.sessionTitle).toBe('Initial title');
    session.setTitle('Renamed');
    expect(session.sessionTitle).toBe('Renamed');
    expect(events).toEqual([]);
  });
});

describe('DeepseekSdkSession main-room callbacks', () => {
  it('startPrompt resolves after the prompt receipt without waiting for settlement', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session, events } = createSession({
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });

    await session.startPrompt({ agent: 'builder', parts: [{ type: 'text', text: 'start me' }] });
    expect(peer.events).not.toContain('process:exit');
    expect(settlements).toEqual([]);
    expect(events).toEqual([]);

    peer.emitStatus(SESSION_ID, 'running');
    peer.emitAssistantMessage(SESSION_ID, 'msg-1', [{ type: 'text', text: 'step done' }]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await flush();

    expect(settlements).toEqual([{ status: 'completed', reasonKind: 'completed' }]);
    expect(events.map((event) => event.type)).toEqual(['message.part.delta', 'session.idle']);
  });

  it('rejects startPrompt before the receipt on invalid input and on a second active prompt', async () => {
    const { session } = createSession();
    await expect(session.startPrompt({ agent: 'builder', parts: [] })).rejects.toThrow(
      'DeepSeek prompt text is empty'
    );
    await session.startPrompt({ agent: 'builder', parts: [{ type: 'text', text: 'first' }] });
    await expect(
      session.startPrompt({ agent: 'builder', parts: [{ type: 'text', text: 'second' }] })
    ).rejects.toThrow('DeepSeek session already has an active prompt');
  });

  it.each([
    [{ kind: 'completed' }, { status: 'completed', reasonKind: 'completed' }],
    [{ kind: 'max-tokens' }, { status: 'completed', reasonKind: 'max-tokens' }],
  ] as const)('reports one settlement for successful turn %j', async (reason, expected) => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session } = createSession({
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'ok' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, reason);
    peer.emitStatus(SESSION_ID, 'idle');
    await pending;
    expect(settlements).toEqual([expected]);
  });

  it.each([
    [
      { kind: 'error', error: { message: 'Provider exploded', code: 'PROVIDER_ERROR' } },
      'failed',
      'error',
      'DeepSeek turn failed: Provider exploded',
    ],
    [
      { kind: 'aborted', reason: { kind: 'user' } },
      'aborted',
      'aborted',
      'DeepSeek turn was aborted.',
    ],
    [{ kind: 'blocked' }, 'failed', 'blocked', 'DeepSeek turn was blocked.'],
    [{ kind: 'interrupted' }, 'failed', 'interrupted', 'DeepSeek turn was interrupted.'],
  ] as const)(
    'reports one settlement for failed turn %j',
    async (reason, status, reasonKind, error) => {
      const settlements: DeepseekTurnSettlement[] = [];
      const { peer, session } = createSession({
        callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
      });
      const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'bad' }] });
      await peer.nextFrame();
      peer.emitTurnEnd(SESSION_ID, reason);
      peer.emitStatus(SESSION_ID, 'idle');
      await expect(pending).rejects.toThrow(error);
      expect(settlements).toEqual([{ status, reasonKind, error }]);
    }
  );

  it('reports a timed_out settlement once when a prompt times out', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session } = createSession({
      promptTimeoutMs: 20,
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    const pending = session.startPrompt({
      agent: 'builder',
      parts: [{ type: 'text', text: 'slow' }],
    });
    await pending;
    await peer.nextFrame();
    await sleep(40);
    expect(settlements).toEqual([
      { status: 'timed_out', reasonKind: 'timed_out', error: 'DeepSeek prompt timed out' },
    ]);
  });

  it('reports two settlements for two turns', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session } = createSession({
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    const first = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'one' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await first;

    const second = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'two' }] });
    await peer.nextFrame();
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await second;

    expect(settlements).toHaveLength(2);
  });

  it('does not report a settlement on close or transport close', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session } = createSession({
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    const pending = session.startPrompt({ agent: 'builder', parts: [{ type: 'text', text: 'x' }] });
    await pending;
    await peer.nextFrame();
    await session.close();
    expect(settlements).toEqual([]);

    const crashed = createSession({
      callbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    await crashed.session.startPrompt({ agent: 'builder', parts: [{ type: 'text', text: 'y' }] });
    await crashed.peer.nextFrame();
    crashed.peer.emitExit(1);
    await flush();
    expect(settlements).toEqual([]);
  });

  it('forwards system/message, tool activity, and committed assistant messages to callbacks', async () => {
    const log: unknown[] = [];
    const { peer, session } = createSession({
      callbacks: {
        onSystemMessage: (message) => log.push({ system: message }),
        onToolActivity: (info) => log.push({ tool: info }),
        onAssistantMessage: (info) => log.push({ assistant: info }),
      },
    });
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'run' }] });
    await peer.nextFrame();

    const systemMessage = {
      id: 'sys-1',
      role: 'system',
      content: [{ type: 'text', text: 'system' }],
      source: { kind: 'system-prompt', sections: [] },
    };
    peer.emitSystemMessage(SESSION_ID, systemMessage);
    peer.emitToolCall(SESSION_ID, { callId: 'call-1', name: 'bash', arguments: {} });
    peer.emitToolCall(SESSION_ID, { callId: 'call-2', arguments: {} });
    peer.emitToolResult(SESSION_ID);
    peer.emitAssistantMessage(SESSION_ID, 'msg-1', [
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'answer' },
    ]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await pending;
    await flush();

    expect(log).toEqual([
      { system: systemMessage },
      { tool: { kind: 'call', toolName: 'bash' } },
      { tool: { kind: 'call' } },
      { tool: { kind: 'result' } },
      { assistant: { messageId: 'msg-1' } },
    ]);
  });

  it('skips an assistant/message without an id for deltas and the callback', async () => {
    const assistant: { messageId: string }[] = [];
    const { peer, session, events } = createSession({
      callbacks: { onAssistantMessage: (info) => assistant.push(info) },
    });
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'blank' }] });
    await peer.nextFrame();
    peer.emitAssistantMessage(SESSION_ID, '', [{ type: 'text', text: 'ignored' }]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await pending;
    await flush();

    expect(assistant).toEqual([]);
    expect(events).toEqual([{ type: 'session.idle', payload: {} }]);
  });

  it('isolates callback faults so deltas and settlement still run', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { peer, session, events } = createSession({
      callbacks: {
        onSystemMessage: () => {
          throw new Error('system fault');
        },
        onAssistantMessage: () => {
          throw new Error('assistant fault');
        },
        onToolActivity: () => {
          throw new Error('tool fault');
        },
        onTurnSettled: (settlement) => {
          settlements.push(settlement);
          throw new Error('settlement fault');
        },
      },
    });
    const pending = session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'faulty' }] });
    await peer.nextFrame();
    peer.emitSystemMessage(SESSION_ID, { id: 'sys-1' });
    peer.emitToolCall(SESSION_ID, { name: 'bash' });
    peer.emitAssistantMessage(SESSION_ID, 'msg-1', [{ type: 'text', text: 'still here' }]);
    peer.emitTurnEnd(SESSION_ID, { kind: 'completed' });
    peer.emitStatus(SESSION_ID, 'idle');
    await expect(pending).resolves.toBeUndefined();
    await flush();

    expect(events.map((event) => event.type)).toEqual(['message.part.delta', 'session.idle']);
    expect(settlements).toEqual([{ status: 'completed', reasonKind: 'completed' }]);
  });

  it('exposes the client pid and forwards child exit events through onExit', async () => {
    const { peer, session } = createSession();
    expect(session.pid).toBe(5150);

    const seen: { code: number | null; signal: NodeJS.Signals | null }[] = [];
    const unsubscribe = session.onExit((code, signal) => seen.push({ code, signal }));
    peer.emitExitWithSignal(0, null);
    expect(seen).toEqual([{ code: 0, signal: null }]);
    unsubscribe();
    const other = createSession();
    const otherSeen: unknown[] = [];
    const remove = other.session.onExit((code, signal) => otherSeen.push({ code, signal }));
    remove();
    other.peer.emitExitWithSignal(null, 'SIGTERM');
    expect(otherSeen).toEqual([]);
  });
});

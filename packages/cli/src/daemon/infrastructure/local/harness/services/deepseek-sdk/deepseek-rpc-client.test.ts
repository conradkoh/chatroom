import { PassThrough, type Readable, type Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  DeepseekRpcClient,
  DeepseekRpcError,
  DeepseekRpcTimeoutError,
  DeepseekTransportClosedError,
  type DeepseekChildLike,
  type DeepseekNotificationHandler,
} from './deepseek-rpc-client.js';

function frameLine(frame: unknown): string {
  return `${JSON.stringify(frame)}\n`;
}

/** Scripted stdio peer over in-memory streams. No child process, no network. */
class InMemoryPeer implements DeepseekChildLike {
  readonly stdin: Writable = new PassThrough();
  readonly stdout: Readable = new PassThrough();
  readonly stderr: Readable = new PassThrough();
  readonly pid = 4242;
  readonly events: string[] = [];
  readonly kill = vi.fn((signal?: NodeJS.Signals) => {
    this.events.push(`kill:${signal ?? 'SIGTERM'}`);
    return true;
  });

  private readonly exitListeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] =
    [];
  private readonly errorListeners: ((error: Error) => void)[] = [];
  private readonly queue: Record<string, unknown>[] = [];
  private readonly waiters: ((frame: Record<string, unknown>) => void)[] = [];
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
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (parsed.method === 'shutdown') this.events.push('shutdown:request');
        const waiter = this.waiters.shift();
        if (waiter) waiter(parsed);
        else this.queue.push(parsed);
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
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for frame')), timeoutMs);
      this.waiters.push((frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  }

  send(frame: unknown): void {
    (this.stdout as PassThrough).write(frameLine(frame));
  }

  sendRaw(text: string): void {
    (this.stdout as PassThrough).write(text);
  }

  writeStderr(text: string): void {
    (this.stderr as PassThrough).write(text);
  }

  emitExit(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.events.push('process:exit');
    for (const listener of [...this.exitListeners]) listener(code, signal);
  }

  emitError(error: Error): void {
    for (const listener of [...this.errorListeners]) listener(error);
  }
}

function startClient(
  peer: InMemoryPeer,
  options?: ConstructorParameters<typeof DeepseekRpcClient>[1]
) {
  const client = new DeepseekRpcClient(peer, options);
  client.start();
  return client;
}

async function settle(ms = 15): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('DeepseekRpcClient framing and requests', () => {
  it('correlates concurrent requests by id across newline-delimited frames', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);

    const first = client.request<string>('first', { a: 1 });
    const second = client.request<number>('second');
    const firstFrame = await peer.nextFrame();
    const secondFrame = await peer.nextFrame();
    expect(firstFrame).toEqual({ jsonrpc: '2.0', id: 1, method: 'first', params: { a: 1 } });
    expect(secondFrame).toEqual({ jsonrpc: '2.0', id: 2, method: 'second' });

    peer.send({ jsonrpc: '2.0', id: 2, result: 42 });
    peer.send({ jsonrpc: '2.0', id: 1, result: 'ok' });
    await expect(second).resolves.toBe(42);
    await expect(first).resolves.toBe('ok');
  });

  it('ignores malformed frames and unknown response ids', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const pending = client.request<string>('ping');
    const frame = await peer.nextFrame();

    peer.sendRaw('not json\n');
    peer.sendRaw('[1,2,3]\n');
    peer.send({ jsonrpc: '2.0', id: 999, result: 'stale' });
    peer.send({ jsonrpc: '2.0', id: frame.id, result: 'pong' });
    await expect(pending).resolves.toBe('pong');
  });

  it('dispatches every notification method to registered handlers', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const calls: [string, Record<string, unknown>][] = [];
    const handler: DeepseekNotificationHandler = (method, params) => calls.push([method, params]);
    const unsubscribe = client.onNotification(handler);

    const notifications = [
      ['session.event', { sessionId: 's', event: { type: 'turn/end', data: {} } }],
      ['session.status', { sessionId: 's', status: 'idle' }],
      [
        'session.query.completed',
        { sessionId: 's', commandId: 'c1', finalResponse: 'done', finishReason: 'stop' },
      ],
      ['subagent.started', { parentSessionId: 's', childSessionId: 'c' }],
      [
        'subagent.finished',
        {
          provider: 'local',
          agentId: 'c',
          parentSessionId: 's',
          childSessionId: 'c',
          status: 'ok',
          stopReason: 'completed',
        },
      ],
    ] as const;
    for (const [method, params] of notifications) {
      peer.send({ jsonrpc: '2.0', method, params });
    }
    await settle();
    expect(calls).toEqual(notifications.map(([method, params]) => [method, params]));

    unsubscribe();
    peer.send({
      jsonrpc: '2.0',
      method: 'session.status',
      params: { sessionId: 's', status: 'idle' },
    });
    await settle();
    expect(calls).toHaveLength(notifications.length);
  });

  it('maps a JSON-RPC error response to DeepseekRpcError with code, message, and data', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const pending = client.request('broken');
    const frame = await peer.nextFrame();
    peer.send({
      jsonrpc: '2.0',
      id: frame.id,
      error: { code: -32603, message: 'provider failed', data: { code: 'UNKNOWN' } },
    });

    const error = await pending.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(DeepseekRpcError);
    expect(error).toMatchObject({
      code: -32603,
      message: 'provider failed',
      data: { code: 'UNKNOWN' },
    });
  });

  it('redacts configured secrets from RPC error messages', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer, { redact: ['secret-token'] });
    const pending = client.request('broken');
    const frame = await peer.nextFrame();
    peer.send({
      jsonrpc: '2.0',
      id: frame.id,
      error: { code: -32603, message: 'leaked secret-token here' },
    });
    await expect(pending).rejects.toThrow('leaked [redacted] here');
  });

  it('maps an unanswered request to a request-timeout error', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer, { requestTimeoutMs: 10 });
    await expect(client.request('slow')).rejects.toBeInstanceOf(DeepseekRpcTimeoutError);
  });

  it('rejects pending requests and notifies listeners when the process exits', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const closed: Error[] = [];
    client.onTransportClosed((error) => closed.push(error));
    const pending = client.request('waiting');
    await peer.nextFrame();

    peer.emitExit(1, null);
    await expect(pending).rejects.toBeInstanceOf(DeepseekTransportClosedError);
    expect(closed).toHaveLength(1);
    expect(client.isClosed).toBe(true);
  });

  it('maps a child error event to a transport-closed rejection', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const pending = client.request('waiting');
    await peer.nextFrame();
    peer.emitError(new Error('spawn ENOENT'));
    await expect(pending).rejects.toThrow('DeepSeek process error: spawn ENOENT');
  });

  it('treats an oversized line as a failed transport and kills the process', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer, { maxLineBytes: 64 });
    const pending = client.request('waiting');
    await peer.nextFrame();

    peer.sendRaw('x'.repeat(128));
    await expect(pending).rejects.toThrow('DeepSeek frame exceeded the line buffer cap');
    expect(peer.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('wraps every wire method with the expected name and params', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);

    const initialize = client.initialize({
      cwd: '/work',
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });
    const initializeFrame = await peer.nextFrame();
    expect(initializeFrame).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        cwd: '/work',
        approvalRequests: true,
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        reasoningEffort: 'high',
      },
    });
    peer.send({
      jsonrpc: '2.0',
      id: initializeFrame.id,
      result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } },
    });
    await expect(initialize).resolves.toEqual({
      serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' },
    });

    const prompt = client.sessionPrompt({
      sessionId: 's1',
      contentBlocks: [{ type: 'text', text: 'hi' }],
    });
    const promptFrame = await peer.nextFrame();
    expect(promptFrame).toMatchObject({
      method: 'session/prompt',
      params: { sessionId: 's1', contentBlocks: [{ type: 'text', text: 'hi' }] },
    });
    peer.send({ jsonrpc: '2.0', id: promptFrame.id, result: { messageId: 'm1' } });
    await expect(prompt).resolves.toEqual({ messageId: 'm1' });

    const query = client.sessionQuery({
      sessionId: 's1',
      contentBlocks: [{ type: 'text', text: '/status' }],
    });
    const queryFrame = await peer.nextFrame();
    expect(queryFrame).toMatchObject({ method: 'session/query' });
    peer.send({ jsonrpc: '2.0', id: queryFrame.id, result: { kind: 'prompt', messageId: 'm2' } });
    await expect(query).resolves.toEqual({ kind: 'prompt', messageId: 'm2' });

    const resume = client.sessionResume({ sessionId: 's1' });
    const resumeFrame = await peer.nextFrame();
    expect(resumeFrame).toMatchObject({ method: 'session/resume', params: { sessionId: 's1' } });
    peer.send({ jsonrpc: '2.0', id: resumeFrame.id, result: {} });
    await expect(resume).resolves.toEqual({});

    const wait = client.sessionWait({ sessionId: 's1' });
    const waitFrame = await peer.nextFrame();
    expect(waitFrame).toMatchObject({ method: 'session/wait', params: { sessionId: 's1' } });
    peer.send({ jsonrpc: '2.0', id: waitFrame.id, result: {} });
    await expect(wait).resolves.toEqual({});

    const getCwd = client.getWorkingDirectory({ sessionId: 's1' });
    const getCwdFrame = await peer.nextFrame();
    expect(getCwdFrame).toMatchObject({
      method: 'session/working-directory/get',
      params: { sessionId: 's1' },
    });
    peer.send({ jsonrpc: '2.0', id: getCwdFrame.id, result: { cwd: '/work' } });
    await expect(getCwd).resolves.toEqual({ cwd: '/work' });

    const setCwd = client.setWorkingDirectory({ sessionId: 's1', path: '/other' });
    const setCwdFrame = await peer.nextFrame();
    expect(setCwdFrame).toMatchObject({
      method: 'session/working-directory/set',
      params: { sessionId: 's1', path: '/other' },
    });
    peer.send({ jsonrpc: '2.0', id: setCwdFrame.id, result: { cwd: '/other' } });
    await expect(setCwd).resolves.toEqual({ cwd: '/other' });
  });
});

describe('DeepseekRpcClient child lifecycle', () => {
  it('exposes the child pid', () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    expect(client.pid).toBe(4242);
  });

  it('notifies exit listeners with the code and signal and isolates listener faults', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const first: (number | NodeJS.Signals | null)[] = [];
    const second: (number | NodeJS.Signals | null)[] = [];
    const removed = vi.fn();
    client.onExit((code, signal) => {
      first.push(code, signal);
      throw new Error('listener fault');
    });
    client.onExit((code, signal) => second.push(code, signal));
    const unsubscribe = client.onExit(removed);
    unsubscribe();

    peer.emitExit(3, 'SIGTERM');
    await settle();
    expect(first).toEqual([3, 'SIGTERM']);
    expect(second).toEqual([3, 'SIGTERM']);
    expect(removed).not.toHaveBeenCalled();
  });

  it('reports a null code and signal when the process exits from a signal only', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    const seen: { code: number | null; signal: NodeJS.Signals | null }[] = [];
    client.onExit((code, signal) => seen.push({ code, signal }));
    peer.emitExit(null, 'SIGKILL');
    await settle();
    expect(seen).toEqual([{ code: null, signal: 'SIGKILL' }]);
  });
});

describe('DeepseekRpcClient server requests', () => {
  it('answers approval/request with rejected', async () => {
    const peer = new InMemoryPeer();
    startClient(peer);

    peer.send({
      jsonrpc: '2.0',
      id: 77,
      method: 'approval/request',
      params: { sessionId: 's1', toolName: 'bash', callId: 'call-1' },
    });
    const response = await peer.nextFrame();
    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 77,
      result: { outcome: 'rejected' },
    });
  });

  it('answers every other server request with -32601', async () => {
    const peer = new InMemoryPeer();
    startClient(peer);

    peer.send({
      jsonrpc: '2.0',
      id: 78,
      method: 'user-question/ask',
      params: { sessionId: 's1' },
    });
    const response = await peer.nextFrame();
    expect(response).toMatchObject({
      jsonrpc: '2.0',
      id: 78,
      error: { code: -32601 },
    });
  });

  it('uses an installed request handler for approval/request and its result', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    client.onRequest(async (method) => {
      if (method === 'approval/request') return { outcome: 'allowed-once' };
      throw new Error('unexpected');
    });

    peer.send({
      jsonrpc: '2.0',
      id: 79,
      method: 'approval/request',
      params: { sessionId: 's1', toolName: 'bash', callId: 'call-1' },
    });
    const response = await peer.nextFrame();
    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 79,
      result: { outcome: 'allowed-once' },
    });
  });

  it('uses a custom request handler when installed and maps its errors to -32603', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer);
    client.onRequest(async (method) => {
      if (method === 'custom/ok') return { accepted: true };
      throw new Error('handler failed');
    });

    peer.send({ jsonrpc: '2.0', id: 1, method: 'custom/ok', params: {} });
    expect(await peer.nextFrame()).toMatchObject({ id: 1, result: { accepted: true } });

    peer.send({ jsonrpc: '2.0', id: 2, method: 'custom/fail', params: {} });
    expect(await peer.nextFrame()).toMatchObject({
      id: 2,
      error: { code: -32603, message: 'handler failed' },
    });
  });
});

describe('DeepseekRpcClient shutdown and stderr', () => {
  it('records shutdown request, stdin EOF, SIGTERM, and SIGKILL in order and is idempotent', async () => {
    const peer = new InMemoryPeer();
    const client = startClient(peer, { disposeEofGraceMs: 10, disposeGraceMs: 10 });

    const closing = client.close();
    const shutdownFrame = await peer.nextFrame();
    expect(shutdownFrame).toEqual({ jsonrpc: '2.0', id: 1, method: 'shutdown' });
    peer.send({ jsonrpc: '2.0', id: shutdownFrame.id, result: {} });

    await closing;
    expect(peer.events).toEqual(['shutdown:request', 'stdin:end', 'kill:SIGTERM', 'kill:SIGKILL']);

    await client.close();
    expect(peer.events).toEqual(['shutdown:request', 'stdin:end', 'kill:SIGTERM', 'kill:SIGKILL']);
  });

  it('stops before signaling when the process exits after stdin EOF', async () => {
    const peer = new InMemoryPeer();
    peer.stdin.on('finish', () => queueMicrotask(() => peer.emitExit(0, null)));
    const client = startClient(peer, { disposeEofGraceMs: 50, disposeGraceMs: 50 });

    const closing = client.close();
    const shutdownFrame = await peer.nextFrame();
    peer.send({ jsonrpc: '2.0', id: shutdownFrame.id, result: {} });
    await closing;

    expect(peer.events).toEqual(['shutdown:request', 'stdin:end', 'process:exit']);
    expect(peer.kill).not.toHaveBeenCalled();
  });

  it('forwards redacted stderr lines to the callback', async () => {
    const peer = new InMemoryPeer();
    const lines: string[] = [];
    const client = startClient(peer, {
      onStderr: (line) => lines.push(line),
      redact: ['super-secret-token'],
    });

    peer.writeStderr('startup token=super-secret-token accepted\n');
    await settle();
    expect(lines).toEqual(['startup token=[redacted] accepted']);
    client.close().catch(() => undefined);
  });
});

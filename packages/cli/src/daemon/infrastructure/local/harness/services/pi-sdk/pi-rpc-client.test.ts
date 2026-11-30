import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { PiRpcClient, type PiRpcChild } from './pi-rpc-client.js';
import { PiSdkStreamAdapter } from './pi-sdk-stream-adapter.js';
import { createHarnessActivityEmitter } from '../../../../../services/service-interfaces.js';
import type { TurnCompletionResult } from '../turn-completion.js';

/** A fake RPC child: `print` is what Pi writes to stdout, `sent()` is what the client wrote. */
function makeRpcChild() {
  const child = new EventEmitter() as unknown as PiRpcChild & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, { pid: 5150, stdin, stdout, stderr });
  let written = '';
  stdin.on('data', (chunk: Buffer) => {
    written += chunk.toString();
  });
  // Split on LF so records written in one chunk still come out one by one.
  const sent = () =>
    written
      .split('\n')
      .filter((record) => record.length > 0)
      .map((record) => JSON.parse(record) as Record<string, unknown>);
  const print = (record: unknown) => stdout.write(Buffer.from(`${JSON.stringify(record)}\n`));
  return { child, stdin, stdout, stderr, sent, print };
}

type FakeRpcChild = ReturnType<typeof makeRpcChild>;

/** Answers the most recent request of `command` the way Pi answers it. */
function answer(fake: FakeRpcChild, command: string, extra?: Record<string, unknown>) {
  const request = fake
    .sent()
    .filter((record) => record['type'] === command)
    .at(-1);
  fake.print({ id: request?.['id'], type: 'response', command, success: true, ...extra });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** U+2028 and U+2029 built from code points, so this source file stays free of literal separators. */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

describe('PiRpcClient framing', () => {
  /** Assistant text that carries both separators, as Pi may print it inside a JSON string. */
  const CONTENT = `a${LINE_SEPARATOR}b${PARAGRAPH_SEPARATOR}c`;
  const RECORD = JSON.stringify({
    type: 'message_end',
    message: { role: 'assistant', content: CONTENT },
  });

  it('splits records on LF only and keeps U+2028 and U+2029 inside a JSON string', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));

    // Cut the text exactly at the separators, which a readline splitter would treat as breaks.
    const lineAt = RECORD.indexOf(LINE_SEPARATOR);
    const paragraphAt = RECORD.indexOf(PARAGRAPH_SEPARATOR);
    fake.stdout.write(RECORD.slice(0, lineAt));
    fake.stdout.write(RECORD.slice(lineAt, paragraphAt));
    fake.stdout.write(`${RECORD.slice(paragraphAt)}\n`);
    await tick();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'message_end', message: { content: CONTENT } });
  });

  it('keeps a record whose UTF-8 bytes are split mid-character across chunks', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));

    // U+2028 is the three bytes E2 80 A8. Cut the buffer one byte into that sequence.
    const bytes = Buffer.from(`${RECORD}\n`, 'utf8');
    const cut = bytes.indexOf(Buffer.from(LINE_SEPARATOR, 'utf8'));
    expect(cut).toBeGreaterThan(-1);
    fake.stdout.write(bytes.subarray(0, cut + 1));
    fake.stdout.write(bytes.subarray(cut + 1));
    await tick();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'message_end', message: { content: CONTENT } });
  });

  it('strips the carriage return from a CRLF terminator', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const warnings: string[] = [];
    client.onStderrLine((line) => warnings.push(line));

    // Stderr is delivered as the line Pi wrote, so a surviving CR would be visible here.
    fake.stderr.write('model catalog is cold\r\n');
    await tick();

    expect(warnings).toEqual(['model catalog is cold']);
  });
});

describe('PiRpcClient', () => {
  it('correlates two outstanding commands answered out of order', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const state = client.request({ type: 'get_state' });
    const abort = client.request({ type: 'abort' });

    const [getStateRecord, abortRecord] = fake.sent();
    expect(getStateRecord!['id']).not.toBe(abortRecord!['id']);

    fake.print({
      id: abortRecord!['id'],
      type: 'response',
      command: 'abort',
      success: true,
    });
    fake.print({
      id: getStateRecord!['id'],
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionId: 'pi-session-1' },
    });

    await expect(abort).resolves.toMatchObject({ command: 'abort' });
    await expect(state).resolves.toMatchObject({
      command: 'get_state',
      data: { sessionId: 'pi-session-1' },
    });
  });

  it('rejects a failed command with Pi’s error', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const setModel = client.request({ type: 'abort' });
    fake.print({
      id: fake.sent()[0]!['id'],
      type: 'response',
      command: 'abort',
      success: false,
      error: 'Model not found: invalid/model',
    });

    await expect(setModel).rejects.toThrow(/Model not found: invalid\/model/);
  });

  it('ignores a response with no id (a parse failure)', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const state = client.request({ type: 'get_state' });
    fake.print({
      type: 'response',
      command: 'parse',
      success: false,
      error: 'Failed to parse command: Unexpected token',
    });
    fake.print({
      id: fake.sent()[0]!['id'],
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionId: 'pi-session-2' },
    });

    await expect(state).resolves.toMatchObject({ data: { sessionId: 'pi-session-2' } });
  });

  it('dispatches session events and never delivers a UI request as an event', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const events: string[] = [];
    client.onEvent((event) => events.push(event.type));

    fake.print({
      type: 'message_update',
      usage: {},
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hi' },
    });
    fake.print({
      type: 'extension_ui_request',
      id: 'ui-1',
      method: 'notify',
      message: 'hello',
    });

    await tick();
    expect(events).toEqual(['message_update']);
  });

  it('cancels every dialog extension_ui_request and nothing for fire-and-forget ones', async () => {
    const fake = makeRpcChild();
    new PiRpcClient(fake.child);

    const requests = [
      { id: 'ui-select', method: 'select', title: 'Pick', options: ['a', 'b'] },
      { id: 'ui-confirm', method: 'confirm', title: 'Sure?', message: 'really' },
      { id: 'ui-input', method: 'input', title: 'Name' },
      { id: 'ui-editor', method: 'editor', title: 'Edit' },
      { id: 'ui-notify', method: 'notify', message: 'done' },
      { id: 'ui-status', method: 'setStatus', statusKey: 'k', statusText: 'busy' },
      { id: 'ui-widget', method: 'setWidget', widgetKey: 'w', widgetLines: ['x'] },
      { id: 'ui-title', method: 'setTitle', title: 'Room' },
      { id: 'ui-text', method: 'set_editor_text', text: 'draft' },
    ];
    for (const request of requests) {
      fake.print({ type: 'extension_ui_request', ...request });
    }

    await tick();
    expect(fake.sent()).toEqual([
      { type: 'extension_ui_response', id: 'ui-select', cancelled: true },
      { type: 'extension_ui_response', id: 'ui-confirm', cancelled: true },
      { type: 'extension_ui_response', id: 'ui-input', cancelled: true },
      { type: 'extension_ui_response', id: 'ui-editor', cancelled: true },
    ]);
  });

  it('promptAndSettle resolves when Pi settles, not when the prompt is accepted', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    let settled = false;
    const prompting = client.promptAndSettle('go', 1000).then(() => {
      settled = true;
    });
    await tick();
    answer(fake, 'prompt', { data: { disposition: 'started' } });
    await tick();
    expect(settled).toBe(false);

    fake.print({ type: 'agent_settled', aborted: false });
    await prompting;
    expect(settled).toBe(true);
  });

  it('promptAndSettle returns at once for a handled prompt', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const prompting = client.promptAndSettle('go', 1000);
    await tick();
    answer(fake, 'prompt', { data: { disposition: 'handled' } });

    await expect(prompting).resolves.toBeUndefined();
  });

  it('abort sends the abort record, then close ends stdin', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const aborting = client.abort(1000);
    await tick();
    expect(fake.sent().at(-1)).toMatchObject({ type: 'abort' });
    answer(fake, 'abort');
    await aborting;

    client.close();
    await tick();
    expect(fake.stdin.writableEnded).toBe(true);
  });

  it('rejects a pending request with the stderr tail when the process exits', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);

    const state = client.request({ type: 'get_state' });
    fake.stderr.write('model catalog unavailable\n');
    await tick();
    fake.child.emit('exit', 1, null);

    await expect(state).rejects.toThrow(/pi rpc process exited/);
    await expect(state).rejects.toThrow(/model catalog unavailable/);
  });

  it('keeps draining stdout after close, so Pi can finish its shutdown', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));

    client.close();
    // Pi writes its remaining events while it winds down; an undrained pipe would block it.
    fake.print({ type: 'agent_settled', aborted: true });
    await tick();

    expect(events).toEqual([{ type: 'agent_settled', aborted: true }]);
  });

  it('a request times out instead of hanging the turn', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child, { requestTimeoutMs: 20 });

    await expect(client.request({ type: 'get_state' })).rejects.toThrow(/timed out after 20ms/);
  });

  it('streams Pi’s wire events into PiSdkStreamAdapter', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const logLines: string[] = [];
    const results: TurnCompletionResult[] = [];
    const adapter = new PiSdkStreamAdapter(
      '[pi-sdk:builder@test',
      (line) => logLines.push(line),
      createHarnessActivityEmitter()
    );
    adapter.onTurnResult((result) => results.push(result));
    client.onEvent((event) => adapter.handleEvent(event));

    const prompting = client.promptAndSettle('hello', 1000);
    await tick();
    answer(fake, 'prompt', { data: { disposition: 'started' } });
    fake.print({
      type: 'message_update',
      usage: {},
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hel' },
    });
    fake.print({
      type: 'message_update',
      usage: {},
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'lo\n' },
    });
    fake.print({
      type: 'tool_execution_start',
      toolCallId: 'call-1',
      toolName: 'bash',
      args: { command: 'ls -la' },
    });
    fake.print({
      type: 'tool_execution_end',
      toolCallId: 'call-1',
      toolName: 'bash',
      result: 'ok',
      isError: false,
    });
    fake.print({
      type: 'message_end',
      message: { role: 'assistant', content: [], stopReason: 'stop' },
    });
    fake.print({ type: 'agent_end', messages: [], willRetry: false });
    fake.print({ type: 'agent_settled', aborted: false });
    await prompting;

    expect(logLines).toContain('[pi-sdk:builder@test text] Hello');
    expect(logLines).toContain('[pi-sdk:builder@test tool: bash] running: ls -la');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: 'completed', source: 'pi-sdk.agent_end' });
  });

  it('settles a wire run whose assistant message ended in error as failed', async () => {
    const fake = makeRpcChild();
    const client = new PiRpcClient(fake.child);
    const results: TurnCompletionResult[] = [];
    const adapter = new PiSdkStreamAdapter(
      '[pi-sdk:builder@test',
      () => undefined,
      createHarnessActivityEmitter()
    );
    adapter.onTurnResult((result) => results.push(result));
    client.onEvent((event) => adapter.handleEvent(event));

    const prompting = client.promptAndSettle('hello', 1000);
    await tick();
    answer(fake, 'prompt', { data: { disposition: 'started' } });
    fake.print({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage: 'provider 400',
      },
    });
    fake.print({ type: 'agent_end', messages: [], willRetry: false });
    fake.print({ type: 'agent_settled', aborted: false });
    await prompting;

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      status: 'failed',
      source: 'pi-sdk.agent_end',
      error: 'provider 400',
    });
  });
});

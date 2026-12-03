/**
 * Prompt-record writer tests.
 *
 * The writer is exercised at its only external boundary, `PromptRecordWritePort.mutation`,
 * which is exactly the Convex client surface production passes in.
 */

import { getFunctionName } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test, vi } from 'vitest';

import { createPromptRecordWriter, type PromptRecordWritePort } from './prompt-record-writer.js';
import type { Id } from '../../api.js';

const SESSION_ID = 'session-test-123' as unknown as SessionId;
const CHATROOM_ID = 'jx750h696te75x67z5q6cbwkph7zvm2x' as unknown as Id<'chatroom_rooms'>;
const MESSAGE_ID = 'msg_456' as unknown as Id<'chatroom_messages'>;
const TASK_ID = 'task_123' as unknown as Id<'chatroom_tasks'>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_KEY_LENGTH = 64;

function makePort(impl?: (endpoint: unknown, args: Record<string, unknown>) => Promise<unknown>) {
  const mutation = vi.fn(impl ?? (() => Promise.resolve(undefined)));
  const port: PromptRecordWritePort = { mutation };
  return { mutation, port };
}

function makeWriter(port: PromptRecordWritePort, extra: { now?: () => number } = {}) {
  return createPromptRecordWriter({
    port,
    sessionId: SESSION_ID,
    chatroomId: CHATROOM_ID,
    role: 'builder',
    ...(extra.now !== undefined ? { now: extra.now } : {}),
  });
}

function endpointName(endpoint: unknown): string {
  return getFunctionName(endpoint as Parameters<typeof getFunctionName>[0]);
}

describe('createPromptRecordWriter', () => {
  test('observeSystemPrompt submits one writeSystemPrompt with the frozen key and body', async () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({
      body: { kind: 'combined_init', text: 'INIT TEXT' },
    });

    expect(mutation).toHaveBeenCalledTimes(1);
    const [endpoint, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(endpointName(endpoint)).toContain('writeSystemPrompt');
    expect(endpointName(endpoint)).not.toContain('writeDeliveredPrompt');
    expect(args).toEqual({
      sessionId: SESSION_ID,
      chatroomId: CHATROOM_ID,
      role: 'builder',
      systemKey: observed.systemKey,
      observedAt: expect.any(Number),
      body: { kind: 'combined_init', text: 'INIT TEXT' },
    });
    expect(args).not.toHaveProperty('harness');
  });

  test('observeSystemPrompt includes harness only when supplied', async () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    writer.observeSystemPrompt({ body: { kind: 'none' }, harness: 'claude-sdk' });

    const [, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(args).toMatchObject({ harness: 'claude-sdk', body: { kind: 'none' } });
  });

  test('observeDeliveredPrompt submits one writeDeliveredPrompt with text, ids and provenance', async () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    writer.observeDeliveredPrompt({
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      deliveryKind: 'cli_get_next_task',
      text: 'DELIVERY TEXT',
      harness: 'claude-sdk',
      systemKey: '11111111-1111-4111-8111-111111111111',
    });

    expect(mutation).toHaveBeenCalledTimes(1);
    const [endpoint, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(endpointName(endpoint)).toContain('writeDeliveredPrompt');
    expect(args).toEqual({
      sessionId: SESSION_ID,
      chatroomId: CHATROOM_ID,
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      role: 'builder',
      deliveryKind: 'cli_get_next_task',
      attemptId: expect.stringMatching(UUID_RE),
      observedAt: expect.any(Number),
      harness: 'claude-sdk',
      systemKey: '11111111-1111-4111-8111-111111111111',
      text: 'DELIVERY TEXT',
    });
  });

  test('observeDeliveredPrompt omits text, systemKey and harness when not supplied', async () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    writer.observeDeliveredPrompt({
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      deliveryKind: 'native_inject',
    });

    const [, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(args).not.toHaveProperty('text');
    expect(args).not.toHaveProperty('systemKey');
    expect(args).not.toHaveProperty('harness');
  });

  test('settling twice never submits twice and the payload stays frozen', async () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({
      body: { kind: 'combined_init', text: 'ONCE' },
    });
    const firstArgs = mutation.mock.calls[0][1] as Record<string, unknown>;

    await observed.observation.settle();
    await observed.observation.settle();

    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0][1]).toBe(firstArgs);
    expect(firstArgs).toMatchObject({ systemKey: observed.systemKey });
  });

  test('a synchronous throw and an asynchronous rejection never leak out of settle or detach', async () => {
    const throwing = makePort(() => {
      throw new Error('boom');
    });
    const throwingWriter = makeWriter(throwing.port);

    const syncObserved = throwingWriter.observeSystemPrompt({ body: { kind: 'none' } });
    await expect(syncObserved.observation.settle()).resolves.toBeUndefined();
    expect(() => syncObserved.observation.detach()).not.toThrow();

    const rejecting = makePort(() => Promise.reject(new Error('async boom')));
    const rejectingWriter = makeWriter(rejecting.port);

    const asyncObserved = rejectingWriter.observeDeliveredPrompt({
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      deliveryKind: 'cli_get_next_task',
      text: 'TEXT',
    });
    await expect(asyncObserved.settle()).resolves.toBeUndefined();
    expect(() => asyncObserved.detach()).not.toThrow();
  });

  test('never logs its arguments or prompt text', async () => {
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
    ];
    const { port } = makePort();
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({
      body: { kind: 'combined_init', text: 'SECRET-PROMPT-TEXT' },
    });
    writer.observeDeliveredPrompt({
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      deliveryKind: 'cli_get_next_task',
      text: 'SECRET-PROMPT-TEXT',
    });
    await observed.observation.settle();

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      for (const call of spy.mock.calls) {
        expect(
          call.some((arg) => typeof arg === 'string' && arg.includes('SECRET-PROMPT-TEXT'))
        ).toBe(false);
      }
      spy.mockRestore();
    }
  });

  test('settle is bounded even when the port never resolves', async () => {
    const { port } = makePort(() => new Promise<unknown>(() => {}));
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({ body: { kind: 'none' } });
    const started = Date.now();
    await observed.observation.settle();
    const elapsed = Date.now() - started;

    // 500 ms settle budget plus 1000 ms of slack: a literal, so this assertion cannot track
    // the implementation it is meant to bound.
    expect(elapsed).toBeLessThan(1500);
  });

  test('detach returns synchronously even when the port never settles', () => {
    const { port } = makePort(() => new Promise<unknown>(() => {}));
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({ body: { kind: 'none' } });
    expect(observed.observation.detach()).toBeUndefined();
  });

  test('default ids are opaque UUIDs within the backend key bound', () => {
    const { mutation, port } = makePort();
    const writer = makeWriter(port);

    const observed = writer.observeSystemPrompt({ body: { kind: 'none' } });
    writer.observeDeliveredPrompt({
      messageId: MESSAGE_ID,
      taskId: TASK_ID,
      deliveryKind: 'cli_get_next_task',
    });

    const [, deliveryArgs] = mutation.mock.calls[1] as [unknown, Record<string, unknown>];
    const attemptId = deliveryArgs.attemptId as string;

    for (const id of [observed.systemKey, attemptId]) {
      expect(id).toMatch(UUID_RE);
      expect(id.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
    }
  });
});

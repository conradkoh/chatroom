import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logs } from './index.js';
import {
  createLogRepository,
  openLogDatabase,
} from '../../daemon/infrastructure/repository/log/index.js';
import type * as LogServerModule from '../../daemon/infrastructure/repository/log/index.js';

const state = vi.hoisted(() => ({ dbPath: '' }));

vi.mock('../../daemon/infrastructure/repository/log/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LogServerModule>();
  return {
    ...actual,
    resolveLogsDbPath: vi.fn(() => state.dbPath),
  };
});

interface JsonLogPayload {
  chatroomId?: string;
  count: number;
  entries: {
    timestamp: number;
    level: string;
    source: string;
    message: string;
    metadata?: Record<string, unknown> | undefined;
  }[];
}

function seedDatabase(): { now: number } {
  const now = Date.now();
  const database = openLogDatabase(state.dbPath);
  const repository = createLogRepository(database);
  repository.appendBatch([
    {
      timestamp: now - 70_000,
      level: 'debug',
      source: 'daemon.misc',
      message: 'entry without metadata',
    },
    {
      timestamp: now - 60_000,
      level: 'info',
      source: 'daemon.startup',
      message: 'startup lock acquired and cleanup complete',
      metadata: { machineId: 'machine-1', phase: 'lock-cleanup' },
    },
    {
      timestamp: now - 50_000,
      level: 'info',
      source: 'daemon.startup',
      message: 'command processing ready — command readiness reached 1234 ms after daemon start',
      metadata: { machineId: 'machine-1', phase: 'command-ready', elapsedMs: 1234 },
    },
    {
      timestamp: now - 40_000,
      level: 'info',
      source: 'harness:opencode-sdk',
      message: 'harness line',
      metadata: { chatroomId: 'room-1', role: 'builder', harness: 'opencode-sdk' },
    },
    {
      timestamp: now - 30_000,
      level: 'warn',
      source: 'daemon.other',
      message: 'daemon entry with machine metadata',
      metadata: { machineId: 'machine-1' },
    },
    {
      timestamp: now - 20_000,
      level: 'error',
      source: 'harness:other',
      message: 'other chatroom line',
      metadata: { chatroomId: 'room-2' },
    },
  ]);
  database.close();
  return { now };
}

function readJsonOutput(spy: ReturnType<typeof vi.spyOn>): JsonLogPayload {
  const rendered = spy.mock.calls.at(-1)?.[0] as string;
  return JSON.parse(rendered) as JsonLogPayload;
}

describe('logs command', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    state.dbPath = join(tmpdir(), `chatroom-logs-test-${randomUUID()}.sqlite`);
    seedDatabase();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
    rmSync(state.dbPath, { force: true });
    rmSync(`${state.dbPath}-wal`, { force: true });
    rmSync(`${state.dbPath}-shm`, { force: true });
  });

  it('lists daemon-scoped entries when chatroomId is omitted', async () => {
    await logs({ since: '15m', format: 'json' });

    const payload = readJsonOutput(logSpy);
    expect(payload.chatroomId).toBeUndefined();
    expect(payload.count).toBe(4);
    expect(payload.entries.map((entry) => entry.source)).toEqual([
      'daemon.misc',
      'daemon.startup',
      'daemon.startup',
      'daemon.other',
    ]);
    expect(payload.entries.every((entry) => entry.metadata?.chatroomId === undefined)).toBe(true);
    expect(
      payload.entries.some((entry) => entry.message.includes('command processing ready'))
    ).toBe(true);
    const startupEntry = payload.entries.find((entry) => entry.source === 'daemon.startup');
    expect(startupEntry).toMatchObject({
      source: 'daemon.startup',
      message: expect.any(String),
      timestamp: expect.any(Number),
      metadata: expect.objectContaining({ machineId: 'machine-1' }),
    });
  });

  it('rejects an empty chatroomId instead of reading daemon-scoped logs', async () => {
    await expect(logs({ chatroomId: '', since: '15m', format: 'json' })).rejects.toThrow(
      '--chatroom-id must not be empty; omit it to select daemon-scoped logs'
    );
  });

  it('keeps chatroom-scoped output limited to that chatroom', async () => {
    await logs({ chatroomId: 'room-1', since: '15m', format: 'json' });

    const payload = readJsonOutput(logSpy);
    expect(payload.chatroomId).toBe('room-1');
    expect(payload.count).toBe(1);
    expect(payload.entries[0]).toMatchObject({
      source: 'harness:opencode-sdk',
      message: 'harness line',
    });
  });

  it('supports source, limit, from, and to in daemon-scoped mode', async () => {
    await logs({ since: '15m', source: 'daemon.startup', format: 'json' });
    expect(readJsonOutput(logSpy).entries).toHaveLength(2);

    await logs({ since: '15m', source: 'daemon.startup', limit: '1', format: 'json' });
    const limited = readJsonOutput(logSpy);
    expect(limited.count).toBe(1);
    expect(limited.entries[0]!.message).toContain('command processing ready');

    const now = Date.now();
    await logs({
      from: String(now - 55_000),
      to: String(now - 45_000),
      format: 'json',
    });
    const ranged = readJsonOutput(logSpy);
    expect(ranged.count).toBe(1);
    expect(ranged.entries[0]!.metadata?.phase).toBe('command-ready');
  });

  it('writes daemon-scoped entries in text format to --output', async () => {
    const outputPath = join(tmpdir(), `chatroom-logs-output-${randomUUID()}.txt`);
    try {
      await logs({ since: '15m', format: 'text', output: outputPath });

      const lines = readFileSync(outputPath, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(4);
      const startupLine = lines.find((line) => line.includes('command processing ready'));
      expect(startupLine).toContain('[info] daemon.startup');
      expect(startupLine).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      rmSync(outputPath, { force: true });
    }
  });

  it('prints daemon startup entries in text mode with timestamp, level, source, and message', async () => {
    await logs({ since: '15m', source: 'daemon.startup', format: 'text' });

    const lines = logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ \[INFO\] daemon\.startup /);
    }
  });

  it('writes JSON output to a file in daemon-scoped mode', async () => {
    const outputPath = join(tmpdir(), `chatroom-logs-output-${randomUUID()}.json`);
    try {
      await logs({ since: '15m', format: 'json', output: outputPath });

      const payload = JSON.parse(readFileSync(outputPath, 'utf8')) as JsonLogPayload;
      expect(payload.count).toBe(4);
      expect(payload.entries[0]!.metadata?.chatroomId).toBeUndefined();
    } finally {
      rmSync(outputPath, { force: true });
    }
  });
});

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AiGatewayConfigStore, removeConnectionFromDraft } from './file-store.js';
import { assertValidLabel, maskApiKey } from './schema.js';
import type { StoredConnection } from './schema.js';

let home: string;
let configPath: string;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-store-test-'));
  configPath = join(home, '.chatroom', 'daemon', 'machine-1', 'ai-gateway', 'config.json');
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

function connection(id: string, label: string, apiKey: string): StoredConnection {
  return {
    id,
    label,
    apiKey,
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('AiGatewayConfigStore', () => {
  it('loads empty defaults when the config file is missing', async () => {
    const store = new AiGatewayConfigStore(configPath);
    await store.load();
    expect(store.getSnapshot()).toEqual({ version: 1, connections: [], precedence: {} });
  });

  it('persists atomically with 0600 file and 0700 directory and reloads across instances', async () => {
    const store = new AiGatewayConfigStore(configPath);
    await store.load();
    const secret = 'sk-test-secret-12345678';
    await store.mutate((draft) => {
      draft.connections.push(connection('c1', 'Primary', secret));
      draft.precedence['deepseek-v4.1-flash'] = ['c1'];
    });

    expect((await fs.stat(configPath)).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(join(home, '.chatroom', 'daemon', 'machine-1', 'ai-gateway'))).mode & 0o777
    ).toBe(0o700);
    const raw = await fs.readFile(configPath, 'utf8');
    expect(JSON.parse(raw)).toMatchObject({
      version: 1,
      connections: [{ id: 'c1', label: 'Primary', apiKey: secret, enabled: true }],
      precedence: { 'deepseek-v4.1-flash': ['c1'] },
    });

    const reloaded = new AiGatewayConfigStore(configPath);
    await reloaded.load();
    expect(reloaded.getSnapshot()).toEqual(store.getSnapshot());

    // Tighten permissions if an existing file was looser.
    await fs.chmod(configPath, 0o644);
    await reloaded.mutate((draft) => {
      const first = draft.connections[0];
      if (!first) throw new Error('connection missing');
      first.enabled = false;
    });
    expect((await fs.stat(configPath)).mode & 0o777).toBe(0o600);
  });

  it('serializes concurrent mutations and returns copies from getSnapshot', async () => {
    const store = new AiGatewayConfigStore(configPath);
    await store.load();
    await Promise.all([
      store.mutate((draft) => {
        draft.connections.push(connection('c1', 'A', 'key-aaaa1111'));
        draft.precedence['model-a'] = ['c1'];
      }),
      store.mutate((draft) => {
        draft.connections.push(connection('c2', 'B', 'key-bbbb2222'));
        draft.precedence['model-b'] = ['c2'];
      }),
    ]);
    expect(store.getSnapshot().precedence).toEqual({ 'model-a': ['c1'], 'model-b': ['c2'] });

    const snapshot = store.getSnapshot();
    snapshot.connections.push(connection('mutated', 'Mutated', 'key-mutated'));
    expect(store.getSnapshot().connections).toHaveLength(2);
    expect(store.getSnapshot().connections.map((entry) => entry.id)).toEqual(['c1', 'c2']);
  });

  it('leaves the file and snapshot unchanged when a mutation throws', async () => {
    const store = new AiGatewayConfigStore(configPath);
    await store.load();
    await store.mutate((draft) => {
      draft.connections.push(connection('c1', 'A', 'key-aaaa1111'));
      draft.precedence['model-a'] = ['c1'];
    });
    await expect(
      store.mutate((draft) => {
        draft.precedence['model-a'] = ['changed'];
        throw new Error('abort');
      })
    ).rejects.toThrow('abort');
    expect(store.getSnapshot().precedence).toEqual({ 'model-a': ['c1'] });
    const onDisk = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      precedence: Record<string, string[]>;
    };
    expect(onDisk.precedence).toEqual({ 'model-a': ['c1'] });
  });

  it('reports a corrupt config file without leaking its contents', async () => {
    await fs.mkdir(join(home, '.chatroom', 'daemon', 'machine-1', 'ai-gateway'), {
      recursive: true,
    });
    await fs.writeFile(configPath, '{ not json sk-secret-value');
    const store = new AiGatewayConfigStore(configPath);
    await expect(store.load()).rejects.toThrow('AI Gateway config file could not be parsed');

    await fs.writeFile(configPath, JSON.stringify({ version: 1, connections: 'nope' }));
    const invalid = new AiGatewayConfigStore(configPath);
    let error: Error | undefined;
    try {
      await invalid.load();
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err));
    }
    expect(error?.message).toContain('AI Gateway config file is invalid');
    expect(error?.message).not.toContain('sk-secret');
  });

  it('rejects stored configs with duplicate IDs, duplicate labels, or dangling precedence', async () => {
    await fs.mkdir(join(home, '.chatroom', 'daemon', 'machine-1', 'ai-gateway'), {
      recursive: true,
    });
    const base = {
      id: 'c1',
      label: 'Primary',
      apiKey: 'sk-secret-config-key',
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const cases = [
      {
        version: 1,
        connections: [base, { ...base, label: 'Other' }],
        precedence: {},
      },
      {
        version: 1,
        connections: [base, { ...base, id: 'c2', label: ' primary ' }],
        precedence: {},
      },
      {
        version: 1,
        connections: [base],
        precedence: { 'deepseek-v4.1-flash': ['missing'] },
      },
      {
        version: 1,
        connections: [base],
        precedence: { 'deepseek-v4.1-flash': ['c1', 'c1'] },
      },
      {
        version: 1,
        connections: [{ ...base, label: '   ', apiKey: '   ' }],
        precedence: {},
      },
    ];
    for (const config of cases) {
      await fs.writeFile(configPath, JSON.stringify(config));
      const store = new AiGatewayConfigStore(configPath);
      await expect(store.load(), JSON.stringify(config.precedence)).rejects.toThrow(
        'AI Gateway config file is invalid'
      );
      await expect(store.load()).rejects.not.toThrow('sk-secret-config-key');
    }
  });

  it('masks keys and returns masked connection views', () => {
    expect(maskApiKey('12345678')).toBe('••••5678');
    expect(maskApiKey('sk-live-abcdefgh')).toBe('••••efgh');
    expect(maskApiKey('short')).toBe('••••');
    expect(maskApiKey('')).toBe('••••');

    const store = new AiGatewayConfigStore(configPath);
    const view = store.toConnectionView(connection('c1', 'Primary', 'sk-live-abcdefgh'));
    expect(view.maskedKey).toBe('••••efgh');
    expect(JSON.stringify(view)).not.toContain('sk-live-abcdefgh');
  });

  it('validates labels case-insensitively after trimming', () => {
    const existing = [connection('c1', ' Primary ', 'key-12345678')];
    expect(assertValidLabel('  Secondary '.trim(), existing)).toBe('Secondary');
    expect(() => assertValidLabel('   ', existing)).toThrowError('Label is required');
    expect(() => assertValidLabel('primary', existing)).toThrowError('Label already exists');
    expect(() => assertValidLabel('PRIMARY', existing)).toThrowError('Label already exists');
    try {
      assertValidLabel('Primary', existing);
    } catch (error) {
      expect(error).toMatchObject({
        code: 'validation_error',
        details: { field: 'label', message: 'Label already exists' },
      });
    }
    expect(assertValidLabel('primary', existing, 'c1')).toBe('primary');
  });

  it('removes a deleted connection ID from every precedence list', async () => {
    const store = new AiGatewayConfigStore(configPath);
    await store.load();
    await store.mutate((draft) => {
      draft.connections.push(connection('c1', 'A', 'key-aaaa1111'));
      draft.connections.push(connection('c2', 'B', 'key-bbbb2222'));
      draft.precedence['model-1'] = ['c1', 'c2'];
      draft.precedence['model-2'] = ['c2'];
    });
    await store.mutate((draft) => {
      expect(removeConnectionFromDraft(draft, 'c1')).toBe(true);
      expect(removeConnectionFromDraft(draft, 'missing')).toBe(false);
    });
    expect(store.getSnapshot()).toMatchObject({
      connections: [{ id: 'c2' }],
      precedence: { 'model-1': ['c2'], 'model-2': ['c2'] },
    });
  });
});

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Effect } from 'effect';
import { afterEach, describe, expect, it } from 'vitest';

import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
import type { SpawnOptions } from '../remote-agent-service.js';
import { DeepseekSdkAgentService } from './deepseek-sdk-agent-service.js';
import {
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';

const originalPath = process.env.PATH ?? '';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  process.env.PATH = originalPath;
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

/** Put a fake `dsh` executable first on PATH. No package install, no network. */
async function installFakeDsh(versionOutput: string): Promise<void> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'fake-dsh-bin-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const script = join(dir, 'dsh');
  await fs.writeFile(script, `#!/bin/sh\nprintf '${versionOutput}\\n'\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath}`;
}

function pathWithoutDsh(): void {
  process.env.PATH = '/usr/bin:/bin';
}

describe('DeepseekSdkAgentService detection', () => {
  it('reports installed and the exact pinned version when dsh reports 0.3.0-rc.4', async () => {
    await installFakeDsh('0.3.0-rc.4');
    const service = new DeepseekSdkAgentService();

    expect(service.id).toBe('deepseek-sdk');
    expect(service.displayName).toBe('DeepSeek (SDK)');
    expect(service.command).toBe('dsh');
    await expect(service.isInstalled()).resolves.toBe(true);
    await expect(service.getVersion()).resolves.toEqual({ version: '0.3.0-rc.4', major: 0 });
    await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
      _tag: 'Installed',
    });
  });

  it('reports not installed when no dsh launcher is on PATH', async () => {
    pathWithoutDsh();
    const service = new DeepseekSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(false);
    await expect(service.getVersion()).resolves.toBeNull();
    await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
      _tag: 'NotInstalled',
    });
  });

  it('reports a detection error with the found version and remedy for another version', async () => {
    await installFakeDsh('0.2.0');
    const service = new DeepseekSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(false);
    await expect(service.getVersion()).resolves.toBeNull();
    const result = await Effect.runPromise(service.detectInstallationEffect());
    expect(result._tag).toBe('DetectionError');
    if (result._tag !== 'DetectionError') return;
    expect(result.reason).toContain('0.2.0');
    expect(result.reason).toContain('npm install -g @deepseek-ai/dsh@0.3.0-rc.4');
  });
});

describe('DeepseekSdkAgentService listModels', () => {
  it('lists direct models always and gateway models only while active routing exists', async () => {
    const service = new DeepseekSdkAgentService();

    const direct = await service.listModels();
    expect(direct).toContain('deepseek-official/deepseek-flash');
    expect(direct).toContain('deepseek-official/deepseek-v4-pro[thinking=max]');
    expect(direct.some((model) => model.startsWith('chatroom-local-ai-gateway/'))).toBe(false);

    setActiveAIGatewayRouting(
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      undefined,
      [],
      {
        models: [
          {
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek V4.1 Flash',
            reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
          },
        ],
      }
    );
    const withGateway = await service.listModels();
    expect(withGateway).toContain('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(withGateway).toContain('chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]');

    setActiveAIGatewayRouting(undefined);
    const afterClear = await service.listModels();
    expect(afterClear.some((model) => model.startsWith('chatroom-local-ai-gateway/'))).toBe(false);
  });
});

describe('DeepseekSdkAgentService main-room guard', () => {
  const spawnOptions: SpawnOptions = {
    workingDir: '/tmp/work',
    prompt: createSpawnPrompt('do work'),
    systemPrompt: 'you are helpful',
    model: 'deepseek-official/deepseek-flash',
    context: { machineId: 'machine-1', chatroomId: 'room-1', role: 'builder' },
    resolvedConvexUrl: 'http://test:3210',
  };

  it('fails spawn before any child process starts', async () => {
    const service = new DeepseekSdkAgentService();

    await expect(service.spawn(spawnOptions)).rejects.toThrow(
      'deepseek-sdk main-room support is not implemented'
    );
    expect(service.getTrackedProcesses()).toEqual([]);
  });

  it('fails resumeTurn without tracking a process', async () => {
    const service = new DeepseekSdkAgentService();

    await expect(service.resumeTurn(42, 'hello')).rejects.toThrow(
      'deepseek-sdk main-room support is not implemented'
    );
    expect(service.getTrackedProcesses()).toEqual([]);
  });
});

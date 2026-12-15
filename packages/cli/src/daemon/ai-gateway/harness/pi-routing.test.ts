import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { getActivePiModelRuntimeOptions, writePiGatewayModels } from './pi-routing.js';
import { importBundledPiSdk } from '../../infrastructure/local/harness/services/pi-sdk/pi-sdk-package.js';
import { setActiveAiGatewayRouting } from '../runtime/active-routing.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-pi' };

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  setActiveAiGatewayRouting(undefined);
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempHome(): Promise<string> {
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-pi-test-'));
  cleanups.push(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  return home;
}

describe('writePiGatewayModels', () => {
  it('copies user models without modifying them and points opencode-go at the gateway', async () => {
    const home = await tempHome();
    const userModelsPath = join(home, '.pi', 'agent', 'models.json');
    await fs.mkdir(join(home, '.pi', 'agent'), { recursive: true });
    const userContent = `${JSON.stringify(
      {
        $schema: 'https://example.test/models.schema.json',
        providers: {
          lmstudio: { baseUrl: 'http://localhost:1234/v1' },
          'opencode-go': {
            baseUrl: 'https://old.example',
            headers: { 'x-user-header': 'keep-me' },
            customField: true,
          },
        },
      },
      null,
      2
    )}\n`;
    await fs.writeFile(userModelsPath, userContent);

    const targetPath = join(
      home,
      '.chatroom',
      'daemon',
      'machine-pi',
      'ai-gateway',
      'pi-models.json'
    );
    await writePiGatewayModels({ userModelsPath, targetPath, routing: ROUTING });

    expect(await fs.readFile(userModelsPath, 'utf8')).toBe(userContent);
    expect((await fs.stat(targetPath)).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(join(home, '.chatroom', 'daemon', 'machine-pi', 'ai-gateway'))).mode & 0o777
    ).toBe(0o700);

    const written = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
      $schema: string;
      providers: Record<string, Record<string, unknown>>;
    };
    expect(written.$schema).toBe('https://example.test/models.schema.json');
    expect(written.providers.lmstudio).toEqual({ baseUrl: 'http://localhost:1234/v1' });
    expect(written.providers['opencode-go']).toMatchObject({
      baseUrl: ROUTING.baseUrl,
      customField: true,
      headers: {
        'x-user-header': 'keep-me',
        'x-chatroom-gateway-token': ROUTING.token,
      },
    });
  });

  it('creates a gateway-only models file when the user file is absent', async () => {
    const home = await tempHome();
    const targetPath = join(home, 'gateway', 'pi-models.json');
    await writePiGatewayModels({
      userModelsPath: join(home, '.pi', 'agent', 'models.json'),
      targetPath,
      routing: ROUTING,
    });
    const written = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
      providers: Record<string, unknown>;
    };
    expect(written.providers).toEqual({
      'opencode-go': {
        baseUrl: ROUTING.baseUrl,
        headers: { 'x-chatroom-gateway-token': ROUTING.token },
      },
    });
  });

  it('rejects a malformed user models file without leaking its content', async () => {
    const home = await tempHome();
    const userModelsPath = join(home, 'models.json');
    await fs.writeFile(userModelsPath, '{ "providers": { "secret": "sk-should-not-leak"');
    const targetPath = join(home, 'gateway', 'pi-models.json');
    let error: Error | undefined;
    try {
      await writePiGatewayModels({ userModelsPath, targetPath, routing: ROUTING });
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err));
    }
    expect(error?.message).toBe('Pi models.json could not be parsed');
    expect(error?.message).not.toContain('sk-should-not-leak');
  });
});

describe('getActivePiModelRuntimeOptions', () => {
  it('returns modelsPath only while routing and models path are active', () => {
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    setActiveAiGatewayRouting(ROUTING, '/tmp/pi-models.json');
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: '/tmp/pi-models.json' });
    setActiveAiGatewayRouting(ROUTING);
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    setActiveAiGatewayRouting(undefined, '/tmp/pi-models.json');
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
  });
});

describe('real Pi ModelRuntime with gateway models file', () => {
  it('resolves opencode-go models with the gateway baseUrl from a temp home', async () => {
    const home = await tempHome();
    const agentDir = join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'test-pi-key' } }),
      { mode: 0o600 }
    );
    const userModelsPath = join(agentDir, 'models.json');
    const userModelsContent = JSON.stringify({
      providers: { lmstudio: { baseUrl: 'http://localhost:1234/v1' } },
    });
    await fs.writeFile(userModelsPath, userModelsContent);
    const targetPath = join(
      home,
      '.chatroom',
      'daemon',
      'machine-pi',
      'ai-gateway',
      'pi-models.json'
    );
    await writePiGatewayModels({ userModelsPath, targetPath, routing: ROUTING });

    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    try {
      const sdk = await importBundledPiSdk();
      const runtime = await sdk.ModelRuntime.create({ modelsPath: targetPath });
      const model = runtime.getModel('opencode-go', 'deepseek-v4.1-flash');
      expect(model).toBeDefined();
      expect(model?.baseUrl).toBe(ROUTING.baseUrl);
      expect(model?.provider).toBe('opencode-go');
      expect(runtime.getModels('opencode-go').length).toBeGreaterThan(0);
      const available = await runtime.getAvailable();
      expect(
        available.some(
          (entry) => entry.provider === 'opencode-go' && entry.id === 'deepseek-v4.1-flash'
        )
      ).toBe(true);
      expect(runtime.getProvider('opencode-go')?.baseUrl).toBe(ROUTING.baseUrl);
      if (!model) throw new Error('opencode-go model missing');
      const auth = await runtime.getAuth(model);
      expect(auth?.auth.headers).toMatchObject({
        'x-chatroom-gateway-token': ROUTING.token,
      });
    } finally {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    }

    // The user's models.json stays untouched and no extra files were written to the user agent dir.
    expect(await fs.readFile(userModelsPath, 'utf8')).toBe(userModelsContent);
    const agentEntries = await fs.readdir(agentDir);
    expect(agentEntries.sort()).toEqual(['auth.json', 'models.json']);
  });
});

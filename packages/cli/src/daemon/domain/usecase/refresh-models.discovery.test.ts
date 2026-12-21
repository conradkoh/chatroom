/**
 * Local harness model discovery — the model-refresh use case helpers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { discoverModels, discoverModelsForHarness } from './refresh-models.js';
import { TEST_MODEL_OPENCODE } from '../../../testing/test-models.js';

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('discoverModels', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns models from the remote agent service', async () => {
    const mockService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue(['gpt-4', TEST_MODEL_OPENCODE]),
    } as any;

    const agentServices = new Map([['opencode-sdk', mockService]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({ 'opencode-sdk': ['gpt-4', TEST_MODEL_OPENCODE] });
    expect(mockService.listModels).toHaveBeenCalledOnce();
  });

  it('returns empty record entry when service throws (non-critical)', async () => {
    const mockService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockRejectedValue(new Error('Service broken')),
    } as any;

    const agentServices = new Map([['opencode-sdk', mockService]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({ 'opencode-sdk': [] });
  });

  it('returns empty record when service is not installed', async () => {
    const mockService = {
      isInstalled: vi.fn().mockResolvedValue(false),
      listModels: vi.fn().mockResolvedValue([]),
    } as any;

    const agentServices = new Map([['opencode-sdk', mockService]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({});
  });

  it('discovers models from multiple harnesses independently', async () => {
    const opencodeService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue(['opencode/model-a']),
    } as any;
    const piService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue([TEST_MODEL_OPENCODE, 'github-copilot/gpt-4o']),
    } as any;

    const agentServices = new Map([
      ['opencode-sdk', opencodeService],
      ['pi-sdk', piService],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({
      'opencode-sdk': ['opencode/model-a'],
      'pi-sdk': [TEST_MODEL_OPENCODE, 'github-copilot/gpt-4o'],
    });
  });

  it('excludes pi harness when pi is not installed, keeps opencode', async () => {
    const opencodeService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue(['opencode/model-a']),
    } as any;
    const piService = {
      isInstalled: vi.fn().mockResolvedValue(false),
      listModels: vi.fn(),
    } as any;

    const agentServices = new Map([
      ['opencode-sdk', opencodeService],
      ['pi-sdk', piService],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({ 'opencode-sdk': ['opencode/model-a'] });
    // pi.listModels should never be called when pi is not installed
    expect(piService.listModels).not.toHaveBeenCalled();
  });

  it('keeps successful harness when other harness listModels throws', async () => {
    const opencodeService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockRejectedValue(new Error('opencode broke')),
    } as any;
    const piService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue(['github-copilot/gpt-4o']),
    } as any;

    const agentServices = new Map([
      ['opencode-sdk', opencodeService],
      ['pi-sdk', piService],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({
      'opencode-sdk': [], // failed → empty array fallback
      'pi-sdk': ['github-copilot/gpt-4o'],
    });
  });

  it('runs harnesses in parallel', async () => {
    const startedAt: [string, number][] = [];

    const createService = (name: string, delayMs: number) => ({
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockImplementation(
        () =>
          new Promise<string[]>((resolve) => {
            startedAt.push([name, Date.now()]);
            setTimeout(() => resolve([`${name}/model`]), delayMs);
          })
      ),
    });

    const agentServices = new Map([
      ['alpha', createService('alpha', 300)],
      ['beta', createService('beta', 200)],
      ['gamma', createService('gamma', 100)],
    ]) as any;

    const discovery = discoverModels(agentServices);
    await vi.advanceTimersByTimeAsync(0);

    expect(startedAt).toHaveLength(3);
    expect(startedAt.map(([name]) => name)).toEqual(['alpha', 'beta', 'gamma']);
    expect(new Set(startedAt.map(([, time]) => time)).size).toBe(1);

    await vi.advanceTimersByTimeAsync(300);
    await expect(discovery).resolves.toEqual({
      alpha: ['alpha/model'],
      beta: ['beta/model'],
      gamma: ['gamma/model'],
    });
  });

  it('skips not-installed harnesses', async () => {
    const installedService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockResolvedValue(['installed/model']),
    } as any;
    const missingService = {
      isInstalled: vi.fn().mockResolvedValue(false),
      listModels: vi.fn(),
    } as any;

    const agentServices = new Map([
      ['installed', installedService],
      ['missing', missingService],
    ]);

    await expect(discoverModels(agentServices)).resolves.toEqual({
      installed: ['installed/model'],
    });
    expect(missingService.listModels).not.toHaveBeenCalled();
  });

  it('returns [] for harness whose listModels throws and warns with structured JSON', async () => {
    const brokenService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockImplementation(() => {
        throw new Error('broken harness');
      }),
    } as any;

    const agentServices = new Map([['broken', brokenService]]);

    await expect(discoverModels(agentServices)).resolves.toEqual({ broken: [] });
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const [warning] = warnSpy.mock.calls[0] ?? [];
    expect(typeof warning).toBe('string');
    expect(JSON.parse(warning)).toEqual({
      event: 'discover-models-error',
      harness: 'broken',
      reason: 'broken harness',
    });
  });

  it('resolves when all harnesses fail', async () => {
    const firstService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockRejectedValue(new Error('first failed')),
    } as any;
    const secondService = {
      isInstalled: vi.fn().mockResolvedValue(true),
      listModels: vi.fn().mockRejectedValue(new Error('second failed')),
    } as any;

    const agentServices = new Map([
      ['first', firstService],
      ['second', secondService],
    ]);

    await expect(discoverModels(agentServices)).resolves.toEqual({
      first: [],
      second: [],
    });
  });
});

describe('discoverModelsForHarness', () => {
  it('returns installed=false without calling listModels when harness is missing', async () => {
    const mockService = {
      isInstalled: vi.fn().mockResolvedValue(false),
      listModels: vi.fn(),
    } as any;

    await expect(discoverModelsForHarness('pi-sdk', mockService)).resolves.toEqual({
      harness: 'pi-sdk',
      models: [],
      installed: false,
    });
    expect(mockService.listModels).not.toHaveBeenCalled();
  });
});


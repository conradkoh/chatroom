/**
 * Local harness model discovery — the model-refresh use case helpers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  discoverModels,
  discoverModelsForHarness,
  type HarnessModelSource,
} from './refresh-models.js';
import { TEST_MODEL_OPENCODE } from '../../../testing/test-models.js';

let warnSpy: ReturnType<typeof vi.spyOn>;

/** One fake harness model source plus its spies, so tests assert the calls they made. */
function fakeService(
  options: {
    installed?: boolean;
    models?: string[];
    listModels?: () => Promise<string[]>;
  } = {}
): {
  source: HarnessModelSource;
  isInstalled: ReturnType<typeof vi.fn>;
  listModels: ReturnType<typeof vi.fn>;
} {
  const isInstalled = vi.fn().mockResolvedValue(options.installed ?? true);
  const listModels = vi.fn(options.listModels ?? (() => Promise.resolve(options.models ?? [])));
  return { source: { isInstalled, listModels }, isInstalled, listModels };
}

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
    const service = fakeService({ models: ['gpt-4', TEST_MODEL_OPENCODE] });

    const agentServices = new Map([['opencode-sdk', service.source]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({ 'opencode-sdk': ['gpt-4', TEST_MODEL_OPENCODE] });
    expect(service.listModels).toHaveBeenCalledOnce();
  });

  it('returns empty record entry when service throws (non-critical)', async () => {
    const service = fakeService({
      listModels: () => Promise.reject(new Error('Service broken')),
    });

    const agentServices = new Map([['opencode-sdk', service.source]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({ 'opencode-sdk': [] });
  });

  it('returns empty record when service is not installed', async () => {
    const service = fakeService({ installed: false });

    const agentServices = new Map([['opencode-sdk', service.source]]);
    const models = await discoverModels(agentServices);
    expect(models).toEqual({});
  });

  it('discovers models from multiple harnesses independently', async () => {
    const opencodeService = fakeService({ models: ['opencode/model-a'] });
    const piService = fakeService({
      models: [TEST_MODEL_OPENCODE, 'github-copilot/gpt-4o'],
    });

    const agentServices = new Map([
      ['opencode-sdk', opencodeService.source],
      ['pi-sdk', piService.source],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({
      'opencode-sdk': ['opencode/model-a'],
      'pi-sdk': [TEST_MODEL_OPENCODE, 'github-copilot/gpt-4o'],
    });
  });

  it('excludes pi harness when pi is not installed, keeps opencode', async () => {
    const opencodeService = fakeService({ models: ['opencode/model-a'] });
    const piService = fakeService({ installed: false });

    const agentServices = new Map([
      ['opencode-sdk', opencodeService.source],
      ['pi-sdk', piService.source],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({ 'opencode-sdk': ['opencode/model-a'] });
    // pi.listModels should never be called when pi is not installed
    expect(piService.listModels).not.toHaveBeenCalled();
  });

  it('keeps successful harness when other harness listModels throws', async () => {
    const opencodeService = fakeService({
      listModels: () => Promise.reject(new Error('opencode broke')),
    });
    const piService = fakeService({ models: ['github-copilot/gpt-4o'] });

    const agentServices = new Map([
      ['opencode-sdk', opencodeService.source],
      ['pi-sdk', piService.source],
    ]);
    const models = await discoverModels(agentServices);

    expect(models).toEqual({
      'opencode-sdk': [], // failed → empty array fallback
      'pi-sdk': ['github-copilot/gpt-4o'],
    });
  });

  it('runs harnesses in parallel', async () => {
    const startedAt: [string, number][] = [];

    const createService = (name: string, delayMs: number) =>
      fakeService({
        listModels: () =>
          new Promise<string[]>((resolve) => {
            startedAt.push([name, Date.now()]);
            setTimeout(() => resolve([`${name}/model`]), delayMs);
          }),
      });

    const agentServices = new Map([
      ['alpha', createService('alpha', 300).source],
      ['beta', createService('beta', 200).source],
      ['gamma', createService('gamma', 100).source],
    ]);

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
    const installedService = fakeService({ models: ['installed/model'] });
    const missingService = fakeService({ installed: false });

    const agentServices = new Map([
      ['installed', installedService.source],
      ['missing', missingService.source],
    ]);

    await expect(discoverModels(agentServices)).resolves.toEqual({
      installed: ['installed/model'],
    });
    expect(missingService.listModels).not.toHaveBeenCalled();
  });

  it('returns [] for harness whose listModels throws and warns with structured JSON', async () => {
    const brokenService = fakeService({
      listModels: () => {
        throw new Error('broken harness');
      },
    });

    const agentServices = new Map([['broken', brokenService.source]]);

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
    const firstService = fakeService({
      listModels: () => Promise.reject(new Error('first failed')),
    });
    const secondService = fakeService({
      listModels: () => Promise.reject(new Error('second failed')),
    });

    const agentServices = new Map([
      ['first', firstService.source],
      ['second', secondService.source],
    ]);

    await expect(discoverModels(agentServices)).resolves.toEqual({
      first: [],
      second: [],
    });
  });
});

describe('discoverModelsForHarness', () => {
  it('returns installed=false without calling listModels when harness is missing', async () => {
    const service = fakeService({ installed: false });

    await expect(discoverModelsForHarness('pi-sdk', service.source)).resolves.toEqual({
      harness: 'pi-sdk',
      models: [],
      installed: false,
    });
    expect(service.listModels).not.toHaveBeenCalled();
  });
});

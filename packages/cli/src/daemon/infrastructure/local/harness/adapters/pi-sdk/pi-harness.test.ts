import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PiSdkHarness, startPiSdkHarness } from './index.js';
import {
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import { importBundledPiSdk } from '../../services/pi-sdk/pi-sdk-package.js';

const mockCreateAgentSession = vi.fn();
const mockSessionManagerList = vi.fn();
const mockSessionManagerCreate = vi.fn();
const mockSessionManagerOpen = vi.fn();
const mockGetAvailable = vi.fn();

/** The real `opencode-go/deepseek-v4.1-flash` catalog entry shape. */
const DEEPSEEK_V41_FLASH = {
  provider: 'opencode-go',
  id: 'deepseek-v4.1-flash',
  reasoning: true,
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
};

const BIG_PICKLE = { provider: 'opencode', id: 'big-pickle', reasoning: false };

vi.mock('../../services/pi-sdk/pi-sdk-package.js', () => ({
  importBundledPiSdk: vi.fn(async () => ({
    ModelRuntime: {
      create: vi.fn(async () => ({
        getAvailable: mockGetAvailable,
        getModels: vi.fn(() => [{ provider: 'opencode', id: 'big-pickle' }]),
        getModel: vi.fn((provider: string, modelId: string) =>
          (provider === 'opencode' && modelId === 'big-pickle') ||
          (provider === 'chatroom-local-ai-gateway' && modelId === 'deepseek-v4.1-flash')
            ? { provider, id: modelId }
            : undefined
        ),
      })),
    },
    createAgentSession: (...args: unknown[]) => mockCreateAgentSession(...args),
    DefaultResourceLoader: vi.fn().mockImplementation(function DefaultResourceLoader() {
      return { reload: vi.fn().mockResolvedValue(undefined) };
    }),
    getAgentDir: vi.fn(() => '/tmp/agent'),
    SessionManager: {
      create: (...args: unknown[]) => mockSessionManagerCreate(...args),
      list: (...args: unknown[]) => mockSessionManagerList(...args),
      open: (...args: unknown[]) => mockSessionManagerOpen(...args),
    },
  })),
  formatPiSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

function stubPiSession(sessionId = 'pi-session-1') {
  const session = {
    sessionId,
    prompt: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockReturnValue(() => {}),
    abort: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
  };
  mockCreateAgentSession.mockResolvedValue({ session });
  return session;
}

/** Builds a harness the same way startPiSdkHarness does: from a ModelRuntime. */
async function createHarness(): Promise<PiSdkHarness> {
  const { ModelRuntime } = await importBundledPiSdk();
  return new PiSdkHarness('/tmp/work', await ModelRuntime.create());
}

describe('PiSdkHarness', () => {
  beforeEach(() => {
    mockCreateAgentSession.mockReset();
    mockSessionManagerList.mockReset();
    mockSessionManagerOpen.mockReset();
    mockGetAvailable.mockReset();
    mockGetAvailable.mockResolvedValue([BIG_PICKLE]);
    mockSessionManagerCreate.mockReturnValue({});
    mockSessionManagerOpen.mockReturnValue({});
  });

  afterEach(() => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: false, enabled: false });
  });

  it('lists a single primary builder agent', async () => {
    const harness = await createHarness();
    const agents = await harness.listAgents();
    expect(agents).toEqual([{ name: 'builder', mode: 'primary' }]);
  });

  it('models() expands thinking levels per available model', async () => {
    mockGetAvailable.mockResolvedValue([DEEPSEEK_V41_FLASH, BIG_PICKLE]);
    const harness = await createHarness();

    const models = await harness.models();

    expect(models.map((m) => m.id)).toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
      'opencode/big-pickle',
    ]);
    expect(models[0]?.name).toBe('deepseek-v4.1-flash');
    expect(models[1]?.name).toBe('opencode-go/deepseek-v4.1-flash[thinking=low]');
    expect(models[4]?.name).toBe('big-pickle');
  });

  it('listProviders() exposes the same expanded ids as models()', async () => {
    mockGetAvailable.mockResolvedValue([DEEPSEEK_V41_FLASH, BIG_PICKLE]);
    const harness = await createHarness();

    const providers = await harness.listProviders();
    const providerModelIds = providers.flatMap((provider) =>
      provider.models.map((model) => `${provider.providerID}/${model.modelID}`)
    );

    expect(providerModelIds).toEqual((await harness.models()).map((m) => m.id));

    const opencodeGo = providers.find((provider) => provider.providerID === 'opencode-go');
    expect(opencodeGo?.models.map((model) => model.modelID)).toEqual([
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash[thinking=low]',
      'deepseek-v4.1-flash[thinking=high]',
      'deepseek-v4.1-flash[thinking=max]',
    ]);
  });

  it('hides stale gateway models and providers while active routing is absent', async () => {
    const gatewayModel = {
      provider: 'chatroom-local-ai-gateway',
      id: 'deepseek-v4.1-flash',
      reasoning: false,
    };
    mockGetAvailable.mockResolvedValue([DEEPSEEK_V41_FLASH, BIG_PICKLE, gatewayModel]);
    setActiveAIGatewayRouting(undefined);
    const harness = await createHarness();

    const hiddenModels = await harness.models();
    expect(hiddenModels.map((model) => model.id)).toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
      'opencode/big-pickle',
    ]);
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toEqual([
      'opencode-go',
      'opencode',
    ]);

    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    expect((await harness.models()).map((model) => model.id)).toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash'
    );
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toContain(
      'chatroom-local-ai-gateway'
    );

    setActiveAIGatewayRouting(undefined);
    expect((await harness.models()).map((model) => model.id)).not.toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash'
    );
    expect((await harness.listProviders()).map((provider) => provider.providerID)).not.toContain(
      'chatroom-local-ai-gateway'
    );
    await harness.close();
  });

  it('creates a session via createAgentSession', async () => {
    stubPiSession();
    const harness = await createHarness();
    const session = await harness.newSession({ model: 'opencode/big-pickle' });
    expect(mockCreateAgentSession).toHaveBeenCalled();
    expect(session.opencodeSessionId).toBe('pi-session-1');
    await harness.close();
  });

  it('passes the model runtime to createAgentSession', async () => {
    stubPiSession();
    const harness = await createHarness();
    await harness.newSession({ model: 'opencode/big-pickle' });
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({ modelRuntime: expect.any(Object) })
    );
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.not.objectContaining({ modelRegistry: expect.anything() })
    );
    await harness.close();
  });

  it('forwards thinkingLevel from bracket model syntax', async () => {
    stubPiSession();
    const harness = await createHarness();
    await harness.newSession({ model: 'opencode/big-pickle[thinking=xhigh]' });
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: 'opencode', id: 'big-pickle' }),
        thinkingLevel: 'xhigh',
      })
    );
    await harness.close();
  });

  it('refuses a gateway model before session creation when routing is absent', async () => {
    stubPiSession();
    setActiveAIGatewayRouting(undefined);
    const harness = await createHarness();
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' })
    ).rejects.toThrow(
      'AI Gateway is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Start the AI Gateway in the daemon and try again.'
    );
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
    await harness.close();
  });

  it('refuses a gateway model with the disabled error while the gateway is ready and disabled', async () => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: true, enabled: false });
    const harness = await createHarness();
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' })
    ).rejects.toThrow(
      'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.'
    );
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
    await harness.close();
  });

  it('allows a gateway model when routing is ready', async () => {
    stubPiSession();
    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    const harness = await createHarness();
    await harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' });
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          provider: 'chatroom-local-ai-gateway',
          id: 'deepseek-v4.1-flash',
        }),
      })
    );
    await harness.close();
  });

  it('resumeSession rejects a gateway model when routing is absent', async () => {
    stubPiSession('resumed-session');
    mockSessionManagerList.mockResolvedValue([
      { id: 'sess-1', path: '/tmp/sess.jsonl', name: 'test' },
    ]);
    setActiveAIGatewayRouting(undefined);
    const harness = await createHarness();
    await expect(
      harness.resumeSession('sess-1' as never, {
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      })
    ).rejects.toThrow(
      'AI Gateway is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Start the AI Gateway in the daemon and try again.'
    );
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
    await harness.close();
  });

  it('resumeSession omits model and thinkingLevel for SDK session-file restore', async () => {
    stubPiSession('resumed-session');
    mockSessionManagerList.mockResolvedValue([
      { id: 'sess-1', path: '/tmp/sess.jsonl', name: 'test' },
    ]);
    const harness = await createHarness();

    await harness.resumeSession('sess-1' as never);

    const call = mockCreateAgentSession.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
    expect(call).toBeDefined();
    expect(call).not.toHaveProperty('model');
    expect(call).not.toHaveProperty('thinkingLevel');
    expect(mockSessionManagerOpen).toHaveBeenCalled();
    await harness.close();
  });

  it('resumeSession forwards thinkingLevel from options.model bracket syntax', async () => {
    stubPiSession('resumed-session');
    mockSessionManagerList.mockResolvedValue([
      { id: 'sess-1', path: '/tmp/sess.jsonl', name: 'test' },
    ]);
    const harness = await createHarness();

    await harness.resumeSession('sess-1' as never, {
      model: 'opencode/big-pickle[thinking=xhigh]',
    });

    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: 'opencode', id: 'big-pickle' }),
        thinkingLevel: 'xhigh',
      })
    );
    await harness.close();
  });

  it('startPiSdkHarness fails when no models available', async () => {
    mockGetAvailable.mockResolvedValue([]);
    await expect(
      startPiSdkHarness({
        harnessName: 'pi-sdk',
        workingDir: '/tmp',
        workspaceId: 'ws-1',
        resolvedConvexUrl: 'http://test:3210',
      })
    ).rejects.toThrow('No Pi models available');
  });
});

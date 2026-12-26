import { describe, expect, it, vi } from 'vitest';

import {
  currentIsFavorite,
  deriveDisplayValues,
  deriveHarnessDisabled,
  deriveModelCatalogLoading,
  deriveModelUnavailable,
  deriveModelWarning,
  deriveRecommendedConfigs,
  isDaemonConnected,
  harnessModelHint,
  resolveHarnessTrigger,
  shouldShowSelectHint,
  type RemoteFormValues,
} from './remoteTabDerivations';
import { CAPABILITIES_REFRESH_HINT } from '../../direct-harness/components/harness-selectors/select-empty-states';
import type { AgentConfig, AgentHarness } from '../../types/machine';

const form: RemoteFormValues = {
  machineId: 'a',
  harness: 'cursor-sdk',
  model: 'm1',
  workingDir: '/form',
};

function mkConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    machineId: 'b',
    hostname: 'host-b',
    role: 'builder',
    agentType: 'opencode-sdk',
    availableHarnesses: ['opencode-sdk'],
    workingDir: '/running',
    updatedAt: 1,
    model: 'm9',
    ...overrides,
  };
}

describe('deriveDisplayValues', () => {
  it('shows the form state when no agent runs', () => {
    expect(deriveDisplayValues(undefined, form)).toBe(form);
  });

  it('shows the running agent while one runs', () => {
    expect(deriveDisplayValues(mkConfig(), form)).toEqual({
      machineId: 'b',
      harness: 'opencode-sdk',
      model: 'm9',
      workingDir: '/running',
    });
  });

  it('keeps the form model when the running agent has none', () => {
    expect(deriveDisplayValues(mkConfig({ model: undefined }), form).model).toBe('m1');
  });
});

describe('deriveModelUnavailable', () => {
  it('is unavailable without a machine', () => {
    expect(deriveModelUnavailable(null, 'cursor-sdk', true)).toBe(true);
  });

  it('is unavailable without a harness', () => {
    expect(deriveModelUnavailable('a', null, true)).toBe(true);
  });

  it('is unavailable when the harness has no models', () => {
    expect(deriveModelUnavailable('a', 'cursor-sdk', false)).toBe(true);
  });

  it('is available with a machine, a harness and models', () => {
    expect(deriveModelUnavailable('a', 'cursor-sdk', true)).toBe(false);
  });
});

describe('deriveModelCatalogLoading', () => {
  it('is loading while the catalog query resolves', () => {
    expect(
      deriveModelCatalogLoading({
        queryLoading: true,
        initialized: true,
        hasMachines: true,
      })
    ).toBe(true);
    expect(
      deriveModelCatalogLoading({
        queryLoading: true,
        initialized: false,
        hasMachines: true,
      })
    ).toBe(true);
  });

  it('is loading until initialization applies while machines exist', () => {
    expect(
      deriveModelCatalogLoading({
        queryLoading: false,
        initialized: false,
        hasMachines: true,
      })
    ).toBe(true);
  });

  it('is settled after initialization when the query is idle', () => {
    expect(
      deriveModelCatalogLoading({
        queryLoading: false,
        initialized: true,
        hasMachines: true,
      })
    ).toBe(false);
  });

  it('is settled without machines even before initialization', () => {
    expect(
      deriveModelCatalogLoading({
        queryLoading: false,
        initialized: false,
        hasMachines: false,
      })
    ).toBe(false);
  });
});

describe('deriveHarnessDisabled', () => {
  it('is disabled while busy', () => {
    expect(deriveHarnessDisabled(true, 'a', 2)).toBe(true);
  });

  it('is disabled without a machine', () => {
    expect(deriveHarnessDisabled(false, null, 2)).toBe(true);
  });

  it('is disabled when the machine has no harnesses', () => {
    expect(deriveHarnessDisabled(false, 'a', 0)).toBe(true);
  });

  it('is enabled when idle with a machine that has harnesses', () => {
    expect(deriveHarnessDisabled(false, 'a', 2)).toBe(false);
  });
});

describe('deriveModelWarning', () => {
  it('warns when a model the machine filter hides is selected and available', () => {
    expect(deriveModelWarning(false, true)).toBe(true);
  });

  it('does not warn for a visible model', () => {
    expect(deriveModelWarning(false, false)).toBe(false);
  });

  it('does not warn when no model is available, even if the selection is hidden', () => {
    expect(deriveModelWarning(true, true)).toBe(false);
  });
});

describe('shouldShowSelectHint', () => {
  const idle = {
    setupMode: false,
    isAgentRunning: false,
    selectedMachineId: null as string | null,
    connectedCount: 2,
    isLoadingMachines: false,
  };

  it('asks for a machine when machines exist and none is selected', () => {
    expect(shouldShowSelectHint(idle)).toBe(true);
  });

  it('is hidden in the setup wizard', () => {
    expect(shouldShowSelectHint({ ...idle, setupMode: true })).toBe(false);
  });

  it('is hidden while an agent runs', () => {
    expect(shouldShowSelectHint({ ...idle, isAgentRunning: true })).toBe(false);
  });

  it('is hidden once a machine is selected', () => {
    expect(shouldShowSelectHint({ ...idle, selectedMachineId: 'a' })).toBe(false);
  });

  it('is hidden when no machine is connected', () => {
    expect(shouldShowSelectHint({ ...idle, connectedCount: 0 })).toBe(false);
  });

  it('is hidden while machines load', () => {
    expect(shouldShowSelectHint({ ...idle, isLoadingMachines: true })).toBe(false);
  });
});

describe('currentIsFavorite', () => {
  it('is false without a current entry, and does not ask the favourites', () => {
    const isFavorite = vi.fn(() => true);
    expect(currentIsFavorite(null, isFavorite)).toBe(false);
    expect(isFavorite).not.toHaveBeenCalled();
  });

  it('asks the favourites about the current entry', () => {
    const entry = { agentHarness: 'cursor-sdk' as AgentHarness, model: 'm1' };
    const isFavorite = vi.fn((e: typeof entry) => e.model === 'm1');
    expect(currentIsFavorite(entry, isFavorite)).toBe(true);
    expect(isFavorite).toHaveBeenCalledWith(entry);
  });
});

describe('deriveRecommendedConfigs', () => {
  const now = Date.now();
  const args = {
    scopeKey: 'scope',
    usage: new Map<string, number[]>(),
    favorites: [] as { agentHarness: AgentHarness; model: string }[],
    availableHarnesses: ['cursor-sdk'] as AgentHarness[],
    displayHarness: null as AgentHarness | null,
    displayModel: null as string | null,
  };

  it('is empty without a scope', () => {
    expect(deriveRecommendedConfigs({ ...args, scopeKey: undefined })).toEqual([]);
  });

  it('leaves out a favourite, since favourites are shown on their own', () => {
    const favorites = [{ agentHarness: 'cursor-sdk' as AgentHarness, model: 'm1' }];
    const usage = new Map([['cursor-sdk|m1', [now]]]);
    const result = deriveRecommendedConfigs({ ...args, favorites, usage });
    expect(result).not.toContainEqual({ agentHarness: 'cursor-sdk', model: 'm1' });
  });

  it('recommends the displayed config only once it has recent usage', () => {
    const display = { ...args, displayHarness: 'cursor-sdk' as AgentHarness, displayModel: 'm3' };
    expect(deriveRecommendedConfigs(display)).toEqual([]);
    const used = new Map([['cursor-sdk|m3', [now]]]);
    expect(deriveRecommendedConfigs({ ...display, usage: used })).toContainEqual({
      agentHarness: 'cursor-sdk',
      model: 'm3',
    });
  });

  it('includes recent usage on an installed harness, and leaves out usage on a missing one', () => {
    const usage = new Map<string, number[]>([
      ['cursor-sdk|m2', [now]],
      ['claude-sdk|m5', [now]],
    ]);
    const result = deriveRecommendedConfigs({ ...args, usage });
    expect(result).toContainEqual({ agentHarness: 'cursor-sdk', model: 'm2' });
    expect(result).not.toContainEqual({ agentHarness: 'claude-sdk', model: 'm5' });
  });

  it('caps the recommendations at three', () => {
    const usage = new Map<string, number[]>([
      ['cursor-sdk|m1', [now]],
      ['cursor-sdk|m2', [now]],
      ['cursor-sdk|m3', [now]],
      ['cursor-sdk|m4', [now]],
    ]);
    expect(deriveRecommendedConfigs({ ...args, usage })).toHaveLength(3);
  });

  it('drops deepseek-sdk from favourites, usage, and the displayed config', () => {
    const available = ['deepseek-sdk', 'cursor-sdk', 'claude-sdk'] as AgentHarness[];
    const favorites = [
      { agentHarness: 'deepseek-sdk' as AgentHarness, model: 'deepseek-official/deepseek-flash' },
    ];
    const usage = new Map<string, number[]>([
      ['deepseek-sdk|deepseek-official/deepseek-flash', [now]],
      ['deepseek-sdk|deepseek-official/deepseek-v4-pro', [now]],
      ['cursor-sdk|m2', [now]],
    ]);
    const result = deriveRecommendedConfigs({
      ...args,
      availableHarnesses: available,
      favorites,
      usage,
      displayHarness: 'deepseek-sdk' as AgentHarness,
      displayModel: 'deepseek-official/deepseek-v4-pro',
    });
    expect(result.some((entry) => entry.agentHarness === 'deepseek-sdk')).toBe(false);
    expect(result).toContainEqual({ agentHarness: 'cursor-sdk', model: 'm2' });
  });
});

describe('isDaemonConnected', () => {
  it('is false without a connectivity map', () => {
    expect(isDaemonConnected(undefined, 'a')).toBe(false);
  });

  it('is false for a machine the map does not list', () => {
    expect(isDaemonConnected(new Map(), 'a')).toBe(false);
  });

  it('is true only for a machine reported connected', () => {
    const map = new Map([
      ['a', { connected: true }],
      ['b', { connected: false }],
    ]);
    expect(isDaemonConnected(map, 'a')).toBe(true);
    expect(isDaemonConnected(map, 'b')).toBe(false);
  });
});

describe('resolveHarnessTrigger', () => {
  const NOTICE =
    'DeepSeek (SDK) is installed on this machine and is available for direct-harness sessions only.';

  it('shows Loading harnesses… while the report is pending', () => {
    expect(
      resolveHarnessTrigger({
        pending: true,
        selected: null,
        versions: {},
        directHarnessOnly: [],
        hasSelectable: false,
      })
    ).toEqual({ text: 'Loading harnesses…', title: 'Select Harness', ariaLabel: 'Select Harness' });
  });

  it('shows the selected harness label with its version', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: 'cursor-sdk',
        versions: { 'cursor-sdk': { version: '1.0.0', major: 1 } },
        directHarnessOnly: [],
        hasSelectable: true,
      })
    ).toEqual({
      text: 'Cursor (SDK) v1.0.0',
      title: 'Select Harness',
      ariaLabel: 'Select Harness',
    });
  });

  it('explains a settled empty list', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: null,
        versions: {},
        directHarnessOnly: [],
        hasSelectable: false,
      })
    ).toEqual({
      text: 'Harness...',
      title: CAPABILITIES_REFRESH_HINT,
      ariaLabel: 'No harnesses available',
    });
  });

  it('names a direct-harness-only harness', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: null,
        versions: {},
        directHarnessOnly: ['deepseek-sdk'],
        hasSelectable: false,
      })
    ).toEqual({
      text: 'DeepSeek (SDK)',
      title: NOTICE,
      ariaLabel: 'DeepSeek (SDK), direct-harness sessions only',
    });
  });

  it('keeps the selected harness when a direct-harness-only harness is also reported', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: 'cursor-sdk',
        versions: {},
        directHarnessOnly: ['deepseek-sdk'],
        hasSelectable: true,
      })
    ).toEqual({ text: 'Cursor (SDK)', title: 'Select Harness', ariaLabel: 'Select Harness' });
  });

  it('shows an enabled placeholder when selectable harnesses exist but none is selected', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: null,
        versions: {},
        directHarnessOnly: [],
        hasSelectable: true,
      })
    ).toEqual({ text: 'Harness...', title: 'Select Harness', ariaLabel: 'Select Harness' });
  });

  it('prefers the placeholder over the locked name when a selectable harness exists', () => {
    expect(
      resolveHarnessTrigger({
        pending: false,
        selected: null,
        versions: {},
        directHarnessOnly: ['deepseek-sdk'],
        hasSelectable: true,
      })
    ).toEqual({ text: 'Harness...', title: 'Select Harness', ariaLabel: 'Select Harness' });
  });
});

describe('harnessModelHint', () => {
  it('names the remedy for a harness with no catalog', () => {
    expect(
      harnessModelHint({ harness: 'opencode-sdk', hasModels: false, modelsLoading: false })
    ).toBe(
      'OpenCode (SDK) has no models on this machine. A turn needs the `opencode` CLI installed here.'
    );
    expect(harnessModelHint({ harness: 'pi-sdk', hasModels: false, modelsLoading: false })).toBe(
      'Pi (SDK) has no models on this machine. A turn needs a Pi provider signed in here: run `pi auth login <provider>`.'
    );
  });

  it('says nothing while the model catalog is still loading', () => {
    expect(
      harnessModelHint({ harness: 'opencode-sdk', hasModels: false, modelsLoading: true })
    ).toBeNull();
    expect(
      harnessModelHint({ harness: 'pi-sdk', hasModels: false, modelsLoading: true })
    ).toBeNull();
  });

  it('says nothing for a harness with models or for a harness without a hint', () => {
    expect(
      harnessModelHint({ harness: 'opencode-sdk', hasModels: true, modelsLoading: false })
    ).toBeNull();
    expect(
      harnessModelHint({ harness: 'claude-sdk', hasModels: false, modelsLoading: false })
    ).toBeNull();
    expect(harnessModelHint({ harness: null, hasModels: false, modelsLoading: false })).toBeNull();
  });
});

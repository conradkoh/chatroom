import { describe, expect, it } from 'vitest';

import { setupStartBlockMessage, type SetupStartBlockInput } from './setupStartBlockMessage';

const base: SetupStartBlockInput = {
  missingRoles: ['coordinator'],
  reportedHarnesses: ['cursor-sdk'],
  modelsByHarness: { 'cursor-sdk': ['cursor-sdk/claude-sonnet'] },
  harnessesLoading: false,
  modelsLoading: false,
  machineName: 'dev-mac',
};

describe('setupStartBlockMessage', () => {
  it('returns null when no permanent role is missing', () => {
    expect(setupStartBlockMessage({ ...base, missingRoles: [] })).toBeNull();
  });

  it('explains a settled machine with no harness', () => {
    expect(setupStartBlockMessage({ ...base, reportedHarnesses: [], modelsByHarness: {} })).toEqual(
      {
        kind: 'no-harness',
        message:
          "No agent harness is installed on dev-mac. Install one, then refresh the machine's capabilities.",
      }
    );
  });

  it('returns roles for a machine that reports only deepseek-sdk with models', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        missingRoles: ['planner', 'builder'],
        reportedHarnesses: ['deepseek-sdk'],
        modelsByHarness: { 'deepseek-sdk': ['deepseek-official/deepseek-flash'] },
      })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: planner, builder' });
  });

  it('returns no-models for a machine that reports only deepseek-sdk with an empty catalog', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: ['deepseek-sdk'],
        modelsByHarness: { 'deepseek-sdk': [] },
      })
    ).toEqual({
      kind: 'no-models',
      message: "No models are available on dev-mac. Refresh the machine's capabilities.",
    });
  });

  it('keeps the role list when deepseek-sdk is reported beside another harness', () => {
    expect(
      setupStartBlockMessage({ ...base, reportedHarnesses: ['deepseek-sdk', 'cursor-sdk'] })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: coordinator' });
  });

  it('explains a settled machine whose harnesses have no models', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: ['cursor-sdk', 'opencode-sdk'],
        modelsByHarness: { 'cursor-sdk': [], 'opencode-sdk': [] },
      })
    ).toEqual({
      kind: 'no-models',
      message: "No models are available on dev-mac. Refresh the machine's capabilities.",
    });
  });

  it('keeps the role list while the harness list is loading', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: [],
        modelsByHarness: {},
        harnessesLoading: true,
      })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: coordinator' });
  });

  it('keeps the role list while a deepseek-sdk report is loading', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: ['deepseek-sdk'],
        harnessesLoading: true,
      })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: coordinator' });
  });

  it('keeps the role list while the model catalog is loading', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: ['cursor-sdk'],
        modelsByHarness: {},
        modelsLoading: true,
      })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: coordinator' });
  });

  it('keeps the role list when any harness has models', () => {
    expect(
      setupStartBlockMessage({
        ...base,
        reportedHarnesses: ['cursor-sdk', 'opencode-sdk'],
        modelsByHarness: { 'cursor-sdk': [], 'opencode-sdk': ['opencode/claude-sonnet'] },
        missingRoles: ['planner', 'builder'],
      })
    ).toEqual({ kind: 'roles', message: 'Select harness and model for: planner, builder' });
  });
});

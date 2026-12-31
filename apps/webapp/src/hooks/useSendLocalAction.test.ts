import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSendLocalAction } from './useSendLocalAction';

const mockMutation = vi.hoisted(() => vi.fn());

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockMutation,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { machines: { sendLocalAction: {} } },
}));

describe('useSendLocalAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMutation.mockResolvedValue({ success: true });
  });

  it('sends filePath for reveal-in-finder', async () => {
    const { result } = renderHook(() => useSendLocalAction());

    await act(async () => {
      await result.current('machine-1', 'reveal-in-finder', '/workspace', {
        filePath: 'src/foo.ts',
      });
    });

    expect(mockMutation).toHaveBeenCalledWith({
      machineId: 'machine-1',
      action: 'reveal-in-finder',
      workingDir: '/workspace',
      filePath: 'src/foo.ts',
    });
  });

  it('omits filePath when the option is undefined', async () => {
    const { result } = renderHook(() => useSendLocalAction());

    await act(async () => {
      await result.current('machine-1', 'open-finder', '/workspace');
    });

    expect(mockMutation).toHaveBeenCalledWith({
      machineId: 'machine-1',
      action: 'open-finder',
      workingDir: '/workspace',
    });
    expect(mockMutation.mock.calls[0]?.[0]).not.toHaveProperty('filePath');
  });

  it('resolves without throwing when the mutation rejects', async () => {
    mockMutation.mockRejectedValue(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useSendLocalAction());

    await act(async () => {
      await result.current('machine-1', 'reveal-in-finder', '/workspace', {
        filePath: 'src/foo.ts',
      });
    });

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

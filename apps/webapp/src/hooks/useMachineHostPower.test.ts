import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMachineHostPower } from './useMachineHostPower';

const mocks = vi.hoisted(() => ({
  result: undefined as unknown,
  args: undefined as unknown,
  endpoint: undefined as unknown,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args: unknown) => {
    mocks.endpoint = query;
    mocks.args = args;
    return mocks.result;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { machines: { getMachineHostPower: 'machines:getMachineHostPower' } },
}));

describe('useMachineHostPower', () => {
  beforeEach(() => {
    mocks.result = undefined;
    mocks.args = undefined;
    mocks.endpoint = undefined;
  });

  it('skips the query when the machine id is null', () => {
    const { result } = renderHook(() => useMachineHostPower(null));

    expect(mocks.args).toBe('skip');
    expect(result.current).toBeUndefined();
  });

  it('reads the per-machine host power query for a machine id', () => {
    renderHook(() => useMachineHostPower('m1'));

    expect(mocks.endpoint).toBe('machines:getMachineHostPower');
    expect(mocks.args).toEqual({ machineId: 'm1' });
  });

  it('returns undefined while the query is loading', () => {
    mocks.result = undefined;
    const { result } = renderHook(() => useMachineHostPower('m1'));

    expect(result.current).toBeUndefined();
  });

  it('returns null when the machine has no reading', () => {
    mocks.result = null;
    const { result } = renderHook(() => useMachineHostPower('m1'));

    expect(result.current).toBeNull();
  });

  it('returns the reading when present', () => {
    mocks.result = { batteryPercent: 82, onAcPower: true };
    const { result } = renderHook(() => useMachineHostPower('m1'));

    expect(result.current).toEqual({ batteryPercent: 82, onAcPower: true });
  });
});

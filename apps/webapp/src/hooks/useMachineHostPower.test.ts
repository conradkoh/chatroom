import { renderHook } from '@testing-library/react';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMachineHostPower, type MachineHostPower } from './useMachineHostPower';

type HostPowerQuery = typeof api.machines.getMachineHostPower;
type HostPowerQueryResult = FunctionReturnType<HostPowerQuery>;

const mocks = vi.hoisted(() => ({
  result: undefined as HostPowerQueryResult | undefined,
  args: undefined as { machineId: string } | 'skip' | undefined,
  query: undefined as HostPowerQuery | undefined,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (
    query: HostPowerQuery,
    args: { machineId: string } | 'skip' | undefined
  ): HostPowerQueryResult | undefined => {
    mocks.query = query;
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
    mocks.query = undefined;
  });

  it('skips the query when the machine id is null', () => {
    const { result } = renderHook(() => useMachineHostPower(null));

    expect(mocks.args).toBe('skip');
    expect(result.current).toBeUndefined();
  });

  it('reads the per-machine host power query for a machine id', () => {
    renderHook(() => useMachineHostPower('m1'));

    expect(mocks.query).toBe('machines:getMachineHostPower');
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
    const reading: MachineHostPower = { batteryPercent: 82, onAcPower: true };
    mocks.result = reading;
    const { result } = renderHook(() => useMachineHostPower('m1'));

    expect(result.current).toEqual({ batteryPercent: 82, onAcPower: true });
  });
});

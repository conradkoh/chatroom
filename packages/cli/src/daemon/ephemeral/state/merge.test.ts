import { describe, expect, it } from 'vitest';

import { mergeFleet, resolveState } from './merge.js';
import type { MachineRecord } from './state-store.js';
import type { FleetRuntimeMachine } from '../runtime/runtime-port.js';

function record(id: string, recordedState: MachineRecord['recordedState']): MachineRecord {
  return {
    id,
    type: 'docker',
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    recordedState,
    recordedAt: '2026-01-01T00:00:00.000Z',
    credentialId: `credential-${id}`,
  };
}

function runtime(id: string, status: 'running' | 'exited' | 'missing'): FleetRuntimeMachine {
  return {
    id,
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-01T00:00:01.000Z',
    status,
    labels: { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' },
  };
}

describe('fleet reconciliation table', () => {
  it('reports an unrecorded running machine as orphaned', () => {
    expect(resolveState(undefined, 'running')).toBe('orphaned');
    expect(resolveState(undefined, 'exited')).toBe('orphaned');
  });

  it('filters an unrecorded missing machine out of the list', () => {
    expect(resolveState(undefined, 'missing')).toBe('not-found');
    const views = mergeFleet({}, [runtime('gone', 'missing')], '/tmp/fleet.sock');
    expect(views).toEqual([]);
  });

  it('reports a running record with a running machine as running', () => {
    expect(resolveState(record('a', 'running'), 'running')).toBe('running');
  });

  it('reports a running record with an exited machine as stopped', () => {
    expect(resolveState(record('a', 'running'), 'exited')).toBe('stopped');
  });

  it('reports a stopped record with a running machine as running', () => {
    expect(resolveState(record('a', 'stopped'), 'running')).toBe('running');
  });

  it('reports a stopped record with an exited machine as stopped', () => {
    expect(resolveState(record('a', 'stopped'), 'exited')).toBe('stopped');
  });

  it('reports an orphaned record as orphaned while the Docker container exists', () => {
    expect(resolveState(record('a', 'orphaned'), 'running')).toBe('orphaned');
    expect(resolveState(record('a', 'orphaned'), 'exited')).toBe('orphaned');
  });

  it('reports any record whose Docker container vanished as not-found', () => {
    expect(resolveState(record('a', 'running'), 'missing')).toBe('not-found');
    expect(resolveState(record('a', 'stopped'), 'missing')).toBe('not-found');
  });
});

describe('mergeFleet', () => {
  it('uses record fields when a record exists and runtime fields otherwise', () => {
    const views = mergeFleet(
      { a: record('a', 'running'), b: record('b', 'running') },
      [runtime('a', 'running'), runtime('c', 'running')],
      '/tmp/fleet.sock'
    );
    expect(views.find((view) => view.runtimeId === 'a')?.createdAt).toBe(
      '2026-01-01T00:00:00.000Z'
    );
    expect(views.find((view) => view.runtimeId === 'c')?.createdAt).toBe(
      '2026-01-01T00:00:01.000Z'
    );
    expect(views.find((view) => view.runtimeId === 'a')?.state).toBe('running');
    expect(views.find((view) => view.runtimeId === 'c')?.state).toBe('orphaned');
    expect(views.find((view) => view.runtimeId === 'c')?.cause).toBe('unrecorded');
  });

  it('keeps a vanished record as not-found', () => {
    const views = mergeFleet({ a: record('a', 'running') }, [], '/tmp/fleet.sock');
    expect(views).toHaveLength(1);
    expect(views[0]?.state).toBe('not-found');
    expect(views[0]?.cause).toBe('runtime');
  });

  it('labels the cause of each state', () => {
    const views = mergeFleet(
      {
        a: record('a', 'stopped'),
        b: record('b', 'running'),
        c: record('c', 'orphaned'),
      },
      [runtime('a', 'exited'), runtime('b', 'exited'), runtime('c', 'running')],
      '/tmp/fleet.sock'
    );
    expect(views.find((view) => view.runtimeId === 'a')?.cause).toBe('daemon-stop');
    expect(views.find((view) => view.runtimeId === 'b')?.cause).toBe('runtime');
    expect(views.find((view) => view.runtimeId === 'c')?.cause).toBe('previous-daemon-run');
    expect(views.find((view) => view.runtimeId === 'c')?.state).toBe('orphaned');
  });

  it('sorts by creation time then id', () => {
    const views = mergeFleet({}, [runtime('b', 'running'), runtime('a', 'running')], '/s');
    expect(views.map((view) => view.runtimeId)).toEqual(['a', 'b']);
  });
});

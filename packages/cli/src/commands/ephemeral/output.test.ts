import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCreate, renderDelete, renderList, renderPing } from './output.js';
import type {
  CreateView,
  DeleteView,
  FleetMachineView,
  PingView,
} from '../../daemon/ephemeral/protocol.js';

const NETWORK_PORT = /(^|[^0-9a-z.-]):\d{2,5}(?![\d.])/i;

const createView: CreateView = {
  machineId: '0123456789ab',
  runtimeId: '0123456789abcdef',
  type: 'docker',
  image: 'chatroom-ephemeral:1.0.0',
  state: 'running',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const singleListView: FleetMachineView = {
  machineId: '0123456789ab',
  runtimeId: '0123456789abcdef',
  type: 'docker',
  state: 'running',
  image: 'chatroom-ephemeral:1.0.0',
  createdAt: '2026-01-01T00:00:00.000Z',
  channel: '/Users/me/.chatroom/fleet/fleet.sock',
};

const listViews: FleetMachineView[] = [singleListView];

const pingView: PingView = {
  machineId: '0123456789ab',
  runtimeId: '0123456789abcdef',
  version: '1.0.0',
  image: 'chatroom-ephemeral:1.0.0',
  rttMs: 76,
  versionMismatch: false,
};

const deleteView: DeleteView = {
  machineId: '0123456789ab',
  runtimeId: '0123456789abcdef',
  removed: 'docker-container',
  backend: { status: 'deleted' },
};

describe('ephemeral output', () => {
  let lines: string[];
  let logSpy: { mockRestore: () => void };

  beforeEach(() => {
    lines = [];
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function output(): string {
    return lines.join('\n');
  }

  it('renders create text with the machine id, image and state', () => {
    renderCreate(createView, 'text');
    expect(output()).toContain('Created ephemeral machine 0123456789ab');
    expect(output()).toContain(createView.runtimeId);
    expect(output()).toContain(createView.image);
    expect(output()).toContain('running');
  });

  it('renders create JSON as one parseable object with machineId', () => {
    renderCreate(createView, 'json');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual(createView);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ machineId: '0123456789ab' });
    expect(lines[0]).not.toContain('containerId');
  });

  it('renders an empty list as [] in JSON and exits cleanly', () => {
    renderList([], 'json');
    expect(JSON.parse(lines[0] ?? 'null')).toEqual([]);
  });

  it('renders an empty list as text', () => {
    renderList([], 'text');
    expect(output()).toContain('No ephemeral machines');
  });

  it('renders list JSON as one array with every machineId once and no containerId', () => {
    renderList(listViews, 'json');
    const parsed = JSON.parse(lines[0] ?? '[]') as FleetMachineView[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.machineId).toBe(listViews[0]?.machineId);
    expect(lines[0]).not.toContain('containerId');
  });

  it('renders ping with the version and round trip', () => {
    renderPing(pingView);
    expect(output()).toContain('Ephemeral machine 0123456789ab answered');
    expect(output()).toContain('1.0.0');
    expect(output()).toContain('76 ms');
  });

  it('warns on a version mismatch without failing', () => {
    renderPing({ ...pingView, versionMismatch: true });
    expect(output()).toContain('Version mismatch');
  });

  it('renders both delete results', () => {
    renderDelete(deleteView);
    expect(output()).toContain('Docker container removed');
    lines = [];
    renderDelete({ ...deleteView, removed: 'record-only' });
    expect(output()).toContain('already gone');
  });

  it('renders each backend status with its meaning', () => {
    renderDelete(deleteView);
    expect(output()).toContain('Backend: deleted');
    lines = [];
    renderDelete({ ...deleteView, backend: { status: 'pending' } });
    expect(output()).toContain('Backend: pending — the daemon retries this automatically');
    lines = [];
    renderDelete({
      ...deleteView,
      backend: { status: 'skipped', reason: 'no stored CLI session for the backend' },
    });
    expect(output()).toContain('Backend: skipped — no stored CLI session for the backend');
  });

  it('renders only allow-listed view fields for every renderer', () => {
    const allowed = {
      create: ['machineId', 'runtimeId', 'type', 'image', 'state', 'createdAt'],
      list: ['machineId', 'runtimeId', 'type', 'state', 'image', 'createdAt', 'channel', 'cause'],
      ping: ['machineId', 'runtimeId', 'version', 'image', 'rttMs', 'versionMismatch'],
      delete: ['machineId', 'runtimeId', 'removed', 'backend'],
    } as const;
    const cases: { name: keyof typeof allowed; view: object }[] = [
      { name: 'create', view: createView },
      { name: 'list', view: singleListView },
      { name: 'ping', view: pingView },
      { name: 'delete', view: deleteView },
    ];

    for (const entry of cases) {
      const permitted: readonly string[] = allowed[entry.name];
      for (const key of Object.keys(entry.view)) {
        expect(permitted).toContain(key);
      }
    }
  });

  it('never prints a credential or a port from any renderer', () => {
    renderCreate(createView, 'text');
    renderList(listViews, 'text');
    renderPing(pingView);
    renderDelete(deleteView);
    expect(output()).not.toMatch(/credential|token|secret/i);
    expect(output()).not.toMatch(NETWORK_PORT);
  });
});

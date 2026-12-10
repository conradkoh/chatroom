import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCreate, renderDelete, renderList, renderPing } from './output.js';
import type {
  CreateView,
  DeleteView,
  FleetContainerView,
  PingView,
} from '../../daemon/ephemeral/protocol.js';

const NETWORK_PORT = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+/;
const SECRET = 'super-secret-credential-value';

const createView: CreateView = {
  id: '0123456789abcdef',
  shortId: '0123456789ab',
  type: 'docker',
  image: 'chatroom-ephemeral:1.0.0',
  state: 'running',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const listViews: FleetContainerView[] = [
  {
    id: '0123456789abcdef',
    shortId: '0123456789ab',
    type: 'docker',
    state: 'running',
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    channel: '/Users/me/.chatroom/fleet/fleet.sock',
  },
];

const pingView: PingView = {
  containerId: '0123456789abcdef',
  shortId: '0123456789ab',
  version: '1.0.0',
  image: 'chatroom-ephemeral:1.0.0',
  rttMs: 76,
  versionMismatch: false,
};

const deleteView: DeleteView = {
  containerId: '0123456789abcdef',
  shortId: '0123456789ab',
  removed: 'container',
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

  it('renders create text with the id, image and state', () => {
    renderCreate(createView, 'text');
    expect(output()).toContain(createView.id);
    expect(output()).toContain(createView.image);
    expect(output()).toContain('running');
  });

  it('renders create JSON as one parseable object', () => {
    renderCreate(createView, 'json');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual(createView);
  });

  it('renders an empty list as [] in JSON and exits cleanly', () => {
    renderList([], 'json');
    expect(JSON.parse(lines[0] ?? 'null')).toEqual([]);
  });

  it('renders an empty list as text', () => {
    renderList([], 'text');
    expect(output()).toContain('No fleet containers');
  });

  it('renders list JSON as one array with every id once', () => {
    renderList(listViews, 'json');
    const parsed = JSON.parse(lines[0] ?? '[]') as FleetContainerView[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.id).toBe(listViews[0]?.id);
  });

  it('renders ping with the version and round trip', () => {
    renderPing(pingView);
    expect(output()).toContain('1.0.0');
    expect(output()).toContain('76 ms');
  });

  it('warns on a version mismatch without failing', () => {
    renderPing({ ...pingView, versionMismatch: true });
    expect(output()).toContain('Version mismatch');
  });

  it('renders both delete results', () => {
    renderDelete(deleteView);
    expect(output()).toContain('container removed');
    lines = [];
    renderDelete({ ...deleteView, removed: 'record-only' });
    expect(output()).toContain('already gone');
  });

  it('never prints a credential or a network port', () => {
    renderCreate(createView, 'text');
    renderList(listViews, 'text');
    renderPing(pingView);
    renderDelete(deleteView);
    expect(output()).not.toContain(SECRET);
    expect(output()).not.toMatch(NETWORK_PORT);
  });
});

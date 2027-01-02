import { createUnknownDaemonSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SETTINGS,
  MODULE_AREA_TOP,
  type ModuleId,
  type ModuleLoadStatus,
  type ShellState,
} from './shell-contract';
import { computeModuleAreaBounds, resolveShellSurface, resolveVisibleModule } from './shell-view';

function shellState(overrides: {
  activeModule?: ModuleId;
  settingsOpen?: boolean;
  chatroomStatus?: 'loading' | 'ready' | 'error';
  machineStatus?: ModuleLoadStatus;
}): ShellState {
  const chatroomStatus = overrides.chatroomStatus ?? 'ready';
  const machineStatus = overrides.machineStatus ?? 'idle';
  return {
    revision: 1,
    activeModule: overrides.activeModule ?? 'chatroom',
    settingsOpen: overrides.settingsOpen ?? false,
    settings: DEFAULT_SETTINGS,
    chatroom: {
      status: chatroomStatus,
      targetUrl: DEFAULT_SETTINGS.chatroomUrl,
      error:
        chatroomStatus === 'error' ? { code: -102, description: 'ERR_CONNECTION_REFUSED' } : null,
    },
    machine: {
      view: {
        status: machineStatus,
        targetUrl: DEFAULT_SETTINGS.daemonUrl,
        error:
          machineStatus === 'error' ? { code: -102, description: 'ERR_CONNECTION_REFUSED' } : null,
      },
      daemon: createUnknownDaemonSnapshot(DEFAULT_SETTINGS.daemonUrl, true),
      daemonAction: null,
    },
  };
}

describe('computeModuleAreaBounds', () => {
  it('keeps the 48 px chrome above the module area', () => {
    expect(MODULE_AREA_TOP).toBe(48);
    expect(computeModuleAreaBounds(1024, 592)).toEqual({ x: 0, y: 48, width: 1024, height: 544 });
    expect(computeModuleAreaBounds(1280, 752)).toEqual({ x: 0, y: 48, width: 1280, height: 704 });
    expect(computeModuleAreaBounds(1920, 1032)).toEqual({
      x: 0,
      y: 48,
      width: 1920,
      height: 984,
    });
  });

  it('never returns a negative height', () => {
    expect(computeModuleAreaBounds(1024, 40)).toEqual({ x: 0, y: 48, width: 1024, height: 0 });
  });
});

describe('resolveVisibleModule', () => {
  it.each<[string, Parameters<typeof shellState>[0], ModuleId | null]>([
    ['settings open on chatroom ready', { settingsOpen: true, chatroomStatus: 'ready' }, null],
    [
      'settings open on machine ready',
      { settingsOpen: true, activeModule: 'machine', machineStatus: 'ready' },
      null,
    ],
    ['chatroom active and loading', { chatroomStatus: 'loading' }, null],
    ['chatroom active and error', { chatroomStatus: 'error' }, null],
    ['chatroom active and ready', { chatroomStatus: 'ready' }, 'chatroom'],
    ['machine active and idle', { activeModule: 'machine', machineStatus: 'idle' }, null],
    ['machine active and loading', { activeModule: 'machine', machineStatus: 'loading' }, null],
    ['machine active and error', { activeModule: 'machine', machineStatus: 'error' }, null],
    ['machine active and ready', { activeModule: 'machine', machineStatus: 'ready' }, 'machine'],
    [
      'machine active while chatroom is loading',
      { activeModule: 'machine', chatroomStatus: 'loading', machineStatus: 'ready' },
      'machine',
    ],
    [
      'chatroom active while machine is ready',
      { activeModule: 'chatroom', chatroomStatus: 'ready', machineStatus: 'ready' },
      'chatroom',
    ],
    [
      'chatroom active and loading while machine is ready',
      { activeModule: 'chatroom', chatroomStatus: 'loading', machineStatus: 'ready' },
      null,
    ],
  ])('%s', (_label, overrides, expected) => {
    expect(resolveVisibleModule(shellState(overrides))).toBe(expected);
  });
});

describe('resolveShellSurface', () => {
  it('returns settings when Settings is open', () => {
    expect(resolveShellSurface(shellState({ settingsOpen: true }))).toEqual({ kind: 'settings' });
  });

  it('returns the launcher for an idle machine module', () => {
    expect(
      resolveShellSurface(shellState({ activeModule: 'machine', machineStatus: 'idle' }))
    ).toEqual({ kind: 'launcher' });
  });

  it('returns the chatroom loading panel with the target URL', () => {
    expect(resolveShellSurface(shellState({ chatroomStatus: 'loading' }))).toEqual({
      kind: 'loading',
      module: 'chatroom',
      targetUrl: DEFAULT_SETTINGS.chatroomUrl,
    });
  });

  it('returns the machine error panel with the error', () => {
    expect(
      resolveShellSurface(shellState({ activeModule: 'machine', machineStatus: 'error' }))
    ).toEqual({
      kind: 'error',
      module: 'machine',
      targetUrl: DEFAULT_SETTINGS.daemonUrl,
      error: { code: -102, description: 'ERR_CONNECTION_REFUSED' },
    });
  });

  it('returns none for a ready active module', () => {
    expect(resolveShellSurface(shellState({ chatroomStatus: 'ready' }))).toEqual({ kind: 'none' });
    expect(
      resolveShellSurface(shellState({ activeModule: 'machine', machineStatus: 'ready' }))
    ).toEqual({ kind: 'none' });
  });
});

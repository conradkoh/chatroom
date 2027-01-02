import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createUnknownDaemonSnapshot,
  type DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { ModuleViewHost } from './module-view-host';
import { createFileSettingsStore, SettingsWriteError } from './settings-store';
import type { SettingsStore } from './settings-store';
import { ShellController } from './shell-controller';
import type { ModuleId, ShellState } from '../shared/shell-contract';
import { resolveShellSurface } from '../shared/shell-view';
import type { ViewBounds } from '../shared/shell-view';

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'desktop-controller-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

type FakeDaemon = {
  getSnapshot(): DaemonStatusSnapshot;
  subscribe: Mock;
  detect: Mock;
  start: Mock;
  restart: Mock;
  update: Mock;
  emit(snapshot: DaemonStatusSnapshot): void;
};

const MACHINE_URL = 'http://127.0.0.1:18765';

function daemonSnapshot(overrides: Partial<DaemonStatusSnapshot> = {}): DaemonStatusSnapshot {
  return { ...createUnknownDaemonSnapshot(MACHINE_URL, true), ...overrides };
}

function createFakeDaemon(): FakeDaemon {
  let snapshot = daemonSnapshot();
  const listeners = new Set<(snapshot: DaemonStatusSnapshot) => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe: vi.fn((listener: (snapshot: DaemonStatusSnapshot) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    detect: vi.fn(async (_url: string) => undefined),
    start: vi.fn(async (_url: string) => undefined),
    restart: vi.fn(async (_url: string) => undefined),
    update: vi.fn(async (_url: string) => undefined),
    emit(next: DaemonStatusSnapshot) {
      snapshot = next;
      for (const listener of listeners) listener(next);
    },
  };
}

type Harness = {
  controller: ShellController;
  host: ModuleViewHost;
  calls: string[];
  states: ShellState[];
  store: SettingsStore;
  contentSize: { width: number; height: number };
  daemon: FakeDaemon;
};

function createHarness(
  overrides: { store?: SettingsStore; daemon?: FakeDaemon; platform?: NodeJS.Platform } = {}
): Harness {
  const calls: string[] = [];
  const states: ShellState[] = [];
  const host: ModuleViewHost = {
    ensureView: vi.fn((module: ModuleId) => {
      calls.push(`ensureView:${module}`);
    }),
    load: vi.fn((module: ModuleId, url: string) => {
      calls.push(`load:${module}:${url}`);
    }),
    setBounds: vi.fn((bounds: ViewBounds) => {
      calls.push(`setBounds:${JSON.stringify(bounds)}`);
    }),
    setVisible: vi.fn((module: ModuleId | null) => {
      calls.push(`setVisible:${module ?? 'null'}`);
    }),
    focus: vi.fn((module: ModuleId) => {
      calls.push(`focus:${module}`);
    }),
    focusHostRenderer: vi.fn(() => {
      calls.push('focusHostRenderer');
    }),
    readChatroomUserId: vi.fn(async () => null),
  };
  const store = overrides.store ?? createFileSettingsStore(join(userDataDir, 'user-data'));
  const contentSize = { width: 1024, height: 592 };
  const daemon = overrides.daemon ?? createFakeDaemon();
  const controller = new ShellController({
    host,
    store,
    getContentSize: () => contentSize,
    onChange: (state) => {
      states.push(state);
      calls.push(`change:${state.revision}`);
    },
    daemon,
    platform: overrides.platform ?? 'darwin',
  });
  return { controller, host, calls, states, store, contentSize, daemon };
}

describe('init', () => {
  it('starts the chatroom module loading with the default URL', () => {
    const { controller, host, calls, states } = createHarness();

    controller.init();

    expect(controller.getState()).toMatchObject({
      revision: 0,
      activeModule: 'chatroom',
      settingsOpen: false,
      chatroom: { status: 'loading', targetUrl: 'http://localhost:3000', error: null },
      machine: {
        view: { status: 'idle', targetUrl: 'http://127.0.0.1:18765', error: null },
        daemon: createUnknownDaemonSnapshot('http://127.0.0.1:18765', true),
        daemonAction: null,
      },
    });
    expect(host.ensureView).toHaveBeenCalledWith('chatroom');
    expect(host.setBounds).toHaveBeenCalledWith({ x: 0, y: 48, width: 1024, height: 544 });
    expect(host.setVisible).toHaveBeenCalledWith(null);
    expect(host.load).toHaveBeenCalledWith('chatroom', 'http://localhost:3000');
    expect(states).toHaveLength(1);
    expect(calls.indexOf('ensureView:chatroom')).toBeLessThan(
      calls.indexOf('load:chatroom:http://localhost:3000')
    );
  });
});

describe('load events', () => {
  it('marks the chatroom ready, reveals the view before emitting, and focuses it', () => {
    const { controller, host, calls } = createHarness();
    controller.init();
    calls.length = 0;

    controller.onLoadFinished('chatroom');

    expect(controller.getState().chatroom.status).toBe('ready');
    expect(controller.getState().revision).toBe(1);
    expect(host.setVisible).toHaveBeenCalledWith('chatroom');
    expect(calls.indexOf('setVisible:chatroom')).toBeLessThan(calls.indexOf('change:1'));
    expect(host.focus).toHaveBeenCalledWith('chatroom');
  });

  it('ignores an aborted load error and keeps the module loading', () => {
    const { controller } = createHarness();
    controller.init();

    controller.onLoadFailed('chatroom', { code: -3, description: 'ERR_ABORTED' });
    expect(controller.getState().chatroom.status).toBe('loading');

    controller.onLoadFinished('chatroom');
    expect(controller.getState().chatroom.status).toBe('ready');
  });

  it('marks the chatroom as an error and keeps the view hidden', () => {
    const { controller, host } = createHarness();
    controller.init();

    controller.onLoadFailed('chatroom', { code: -102, description: 'ERR_CONNECTION_REFUSED' });

    expect(controller.getState().chatroom).toEqual({
      status: 'error',
      targetUrl: 'http://localhost:3000',
      error: { code: -102, description: 'ERR_CONNECTION_REFUSED' },
    });
    expect(host.setVisible).toHaveBeenLastCalledWith(null);
  });
});

describe('module switching', () => {
  it('hides the chatroom view without reloading when switching to machine', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    vi.mocked(host.load).mockClear();

    await controller.setModule('machine');

    expect(controller.getState().activeModule).toBe('machine');
    expect(resolveShellSurface(controller.getState())).toEqual({ kind: 'launcher' });
    expect(host.setVisible).toHaveBeenLastCalledWith(null);
    expect(host.load).not.toHaveBeenCalled();
  });

  it('closes Settings when the active module is selected again', async () => {
    const { controller } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    await controller.setSettingsOpen(true);

    await controller.setModule('chatroom');

    expect(controller.getState().settingsOpen).toBe(false);
    expect(resolveShellSurface(controller.getState())).toEqual({ kind: 'none' });
  });

  it('treats selecting the active module while Settings is closed as a no-op', async () => {
    const { controller, states } = createHarness();
    controller.init();
    const before = states.length;

    await controller.setModule('chatroom');

    expect(states).toHaveLength(before);
  });

  it('loads the daemon URL when the entry opens and keeps both views across switches', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    await controller.setModule('machine');
    vi.mocked(host.load).mockClear();

    await controller.openMachineEntry();

    expect(host.load).toHaveBeenCalledTimes(1);
    expect(host.load).toHaveBeenCalledWith('machine', 'http://127.0.0.1:18765');
    expect(controller.getState().machine.view.status).toBe('loading');

    controller.onLoadFinished('machine');
    expect(controller.getState().machine.view.status).toBe('ready');
    expect(host.setVisible).toHaveBeenLastCalledWith('machine');
    expect(host.focus).toHaveBeenCalledWith('machine');

    await controller.setModule('chatroom');
    expect(host.setVisible).toHaveBeenLastCalledWith('chatroom');
    await controller.setModule('machine');
    expect(host.setVisible).toHaveBeenLastCalledWith('machine');
    expect(host.load).toHaveBeenCalledTimes(1);
  });

  it('does not reopen a machine view that is already loading or ready', async () => {
    const { controller, host } = createHarness();
    controller.init();
    await controller.setModule('machine');
    await controller.openMachineEntry();
    vi.mocked(host.load).mockClear();

    await controller.openMachineEntry();

    expect(host.load).not.toHaveBeenCalled();
  });
});

describe('retry', () => {
  it('retries the chatroom module by loading the saved URL again', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFailed('chatroom', { code: -102, description: 'ERR_CONNECTION_REFUSED' });
    vi.mocked(host.load).mockClear();

    await controller.retryModule('chatroom');

    expect(controller.getState().chatroom.status).toBe('loading');
    expect(host.load).toHaveBeenCalledWith('chatroom', 'http://localhost:3000');
  });

  it('retries the machine module by loading the saved daemon URL again', async () => {
    const { controller, host } = createHarness();
    controller.init();
    await controller.setModule('machine');
    await controller.openMachineEntry();
    controller.onLoadFailed('machine', { code: -102, description: 'ERR_CONNECTION_REFUSED' });
    expect(controller.getState().machine.view.status).toBe('error');
    vi.mocked(host.load).mockClear();

    await controller.retryModule('machine');

    expect(controller.getState().machine.view).toEqual({
      status: 'loading',
      targetUrl: 'http://127.0.0.1:18765',
      error: null,
    });
    expect(host.load).toHaveBeenCalledWith('machine', 'http://127.0.0.1:18765');
    expect(host.setVisible).toHaveBeenLastCalledWith(null);
  });
});

describe('settings', () => {
  it('hides the module view and shows the Settings surface when Settings opens', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');

    await controller.setSettingsOpen(true);

    expect(host.setVisible).toHaveBeenLastCalledWith(null);
    expect(resolveShellSurface(controller.getState())).toEqual({ kind: 'settings' });
  });

  it('focuses the visible module when Settings closes onto a ready view', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    await controller.setSettingsOpen(true);
    vi.mocked(host.focus).mockClear();

    await controller.setSettingsOpen(false);

    expect(host.focus).toHaveBeenCalledWith('chatroom');
  });

  it('rejects an invalid chatroom URL without writing the store or changing state', async () => {
    const store = createFileSettingsStore(join(userDataDir, 'user-data'));
    const saveSpy = vi.spyOn(store, 'save');
    const { controller, states } = createHarness({ store });
    controller.init();
    const before = controller.getState();
    const beforeCount = states.length;

    const result = await controller.saveSettings({
      chatroomUrl: 'localhost:3000',
      daemonUrl: 'http://127.0.0.1:18765',
    });

    expect(result).toEqual({
      ok: false,
      reason: 'invalid',
      field: 'chatroomUrl',
      code: 'URL_SCHEME_UNSUPPORTED',
    });
    expect(saveSpy).not.toHaveBeenCalled();
    expect(controller.getState()).toBe(before);
    expect(states).toHaveLength(beforeCount);
  });

  it('reports the daemon field when only the daemon URL is invalid', async () => {
    const { controller } = createHarness();
    controller.init();

    const result = await controller.saveSettings({
      chatroomUrl: 'http://localhost:3000',
      daemonUrl: '   ',
    });

    expect(result).toEqual({
      ok: false,
      reason: 'invalid',
      field: 'daemonUrl',
      code: 'URL_EMPTY',
    });
  });

  it('writes trimmed values and reloads only the changed module', async () => {
    const { controller, host, store } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    vi.mocked(host.load).mockClear();

    const result = await controller.saveSettings({
      chatroomUrl: '  http://localhost:4000  ',
      daemonUrl: 'http://127.0.0.1:18765',
    });

    expect(result).toEqual({
      ok: true,
      settings: { chatroomUrl: 'http://localhost:4000', daemonUrl: 'http://127.0.0.1:18765' },
    });
    expect(store.load()).toEqual({
      chatroomUrl: 'http://localhost:4000',
      daemonUrl: 'http://127.0.0.1:18765',
    });
    expect(host.load).toHaveBeenCalledTimes(1);
    expect(host.load).toHaveBeenCalledWith('chatroom', 'http://localhost:4000');
    expect(controller.getState().chatroom).toEqual({
      status: 'loading',
      targetUrl: 'http://localhost:4000',
      error: null,
    });
    expect(controller.getState().machine.view.status).toBe('idle');
  });

  it('keeps an idle machine module on the launcher when its URL changes', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    vi.mocked(host.load).mockClear();

    const result = await controller.saveSettings({
      chatroomUrl: 'http://localhost:3000',
      daemonUrl: 'http://127.0.0.1:28765',
    });

    expect(result.ok).toBe(true);
    expect(controller.getState().machine.view).toEqual({
      status: 'idle',
      targetUrl: 'http://127.0.0.1:28765',
      error: null,
    });
    expect(host.load).not.toHaveBeenCalled();
  });

  it('reloads a ready machine view when its URL changes', async () => {
    const { controller, host } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    await controller.setModule('machine');
    await controller.openMachineEntry();
    controller.onLoadFinished('machine');
    vi.mocked(host.load).mockClear();

    const result = await controller.saveSettings({
      chatroomUrl: 'http://localhost:3000',
      daemonUrl: 'http://127.0.0.1:28765',
    });

    expect(result.ok).toBe(true);
    expect(controller.getState().machine.view).toEqual({
      status: 'loading',
      targetUrl: 'http://127.0.0.1:28765',
      error: null,
    });
    expect(host.load).toHaveBeenCalledTimes(1);
    expect(host.load).toHaveBeenCalledWith('machine', 'http://127.0.0.1:28765');
  });

  it('returns write_failed and leaves state unchanged when the store throws', async () => {
    const store: SettingsStore = {
      load: () => ({ chatroomUrl: 'http://localhost:3000', daemonUrl: 'http://127.0.0.1:18765' }),
      save: () => {
        throw new SettingsWriteError();
      },
    };
    const { controller, states, host } = createHarness({ store });
    controller.init();
    const before = controller.getState();
    const beforeCount = states.length;

    const result = await controller.saveSettings({
      chatroomUrl: 'http://localhost:4000',
      daemonUrl: 'http://127.0.0.1:18765',
    });

    expect(result).toEqual({
      ok: false,
      reason: 'write_failed',
      code: 'SETTINGS_WRITE_FAILED',
    });
    expect(controller.getState()).toBe(before);
    expect(states).toHaveLength(beforeCount);
    expect(host.load).toHaveBeenCalledTimes(1);
  });
});

describe('revision and resize', () => {
  it('increments revision by 1 on every state change', async () => {
    const { controller, states } = createHarness();
    controller.init();
    controller.onLoadFinished('chatroom');
    await controller.setModule('machine');
    await controller.setSettingsOpen(true);
    await controller.setSettingsOpen(false);

    expect(states.map((state) => state.revision)).toEqual([0, 1, 2, 3, 4]);
  });

  it('re-applies the bounds on resize', () => {
    const { controller, host, contentSize } = createHarness();
    controller.init();
    vi.mocked(host.setBounds).mockClear();
    contentSize.width = 1920;
    contentSize.height = 1032;

    controller.onResize();

    expect(host.setBounds).toHaveBeenCalledWith({ x: 0, y: 48, width: 1920, height: 984 });
  });
});

describe('daemon detection and actions', () => {
  it('starts with an unknown daemon snapshot and detects on init', () => {
    const { controller, daemon } = createHarness();

    controller.init();

    expect(controller.getState().machine.daemon).toMatchObject({
      state: 'unknown',
      daemonUrl: MACHINE_URL,
    });
    expect(controller.getState().machine.daemonAction).toBeNull();
    expect(daemon.detect).toHaveBeenCalledWith(MACHINE_URL);
  });

  it('detects again when the machine module is selected', async () => {
    const { controller, daemon } = createHarness();
    controller.init();
    daemon.detect.mockClear();

    await controller.setModule('machine');

    expect(daemon.detect).toHaveBeenCalledWith(MACHINE_URL);
  });

  it('resets the snapshot and detects with the new URL when the daemon URL changes', async () => {
    const { controller, daemon } = createHarness();
    controller.init();
    daemon.emit(daemonSnapshot({ state: 'running_and_current' }));
    daemon.detect.mockClear();

    const result = await controller.saveSettings({
      chatroomUrl: 'http://localhost:3000',
      daemonUrl: 'http://127.0.0.1:28765',
    });

    expect(result.ok).toBe(true);
    expect(controller.getState().machine.daemon).toMatchObject({
      state: 'unknown',
      daemonUrl: 'http://127.0.0.1:28765',
    });
    expect(controller.getState().machine.daemonAction).toBeNull();
    expect(daemon.detect).toHaveBeenCalledWith('http://127.0.0.1:28765');
  });

  it('does not re-detect when only the chatroom URL changes', async () => {
    const { controller, daemon } = createHarness();
    controller.init();
    daemon.detect.mockClear();

    await controller.saveSettings({
      chatroomUrl: 'http://localhost:4000',
      daemonUrl: MACHINE_URL,
    });

    expect(daemon.detect).not.toHaveBeenCalled();
  });

  it('applies monitor snapshots to state and increments the revision', () => {
    const { controller, states, daemon } = createHarness();
    controller.init();
    const before = states.length;

    daemon.emit(daemonSnapshot({ state: 'running_and_current' }));

    expect(controller.getState().machine.daemon.state).toBe('running_and_current');
    expect(states).toHaveLength(before + 1);
    expect(states[states.length - 1].revision).toBeGreaterThan(states[before - 1].revision);
  });

  it('refreshDaemon calls detect and never sets daemonAction', async () => {
    const { controller, daemon, states } = createHarness();
    controller.init();
    daemon.detect.mockClear();
    const before = states.length;

    await controller.refreshDaemon();

    expect(daemon.detect).toHaveBeenCalledWith(MACHINE_URL);
    expect(states.slice(before).every((state) => state.machine.daemonAction === null)).toBe(true);
  });

  it.each(['start', 'restart', 'update'] as const)(
    'tracks daemonAction during %s and clears it after',
    async (action) => {
      const daemon = createFakeDaemon();
      let release: () => void = () => undefined;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      daemon[action].mockImplementation(() => pending);
      const { controller, states } = createHarness({ daemon });
      controller.init();

      const promise =
        action === 'start'
          ? controller.startDaemon()
          : action === 'restart'
            ? controller.restartDaemon()
            : controller.updateDaemon();

      expect(controller.getState().machine.daemonAction).toBe(action);
      expect(states[states.length - 1].machine.daemonAction).toBe(action);
      expect(daemon[action]).toHaveBeenCalledWith(MACHINE_URL);

      release();
      await promise;

      expect(controller.getState().machine.daemonAction).toBeNull();
      expect(states[states.length - 1].machine.daemonAction).toBeNull();
    }
  );

  it('ignores an in-flight action snapshot after a daemon URL change and detects again', async () => {
    const daemon = createFakeDaemon();
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    daemon.start.mockImplementation(() => pending);
    const { controller } = createHarness({ daemon });
    controller.init();
    daemon.emit(daemonSnapshot({ state: 'installed_and_stopped' }));
    daemon.detect.mockClear();

    const startPromise = controller.startDaemon();
    await controller.saveSettings({
      chatroomUrl: 'http://localhost:3000',
      daemonUrl: 'http://127.0.0.1:28765',
    });
    expect(daemon.detect).toHaveBeenCalledWith('http://127.0.0.1:28765');

    daemon.emit(daemonSnapshot({ daemonUrl: MACHINE_URL, state: 'running_and_current' }));
    expect(controller.getState().machine.daemon).toMatchObject({
      state: 'unknown',
      daemonUrl: 'http://127.0.0.1:28765',
    });

    release();
    await startPromise;

    expect(controller.getState().machine.daemonAction).toBeNull();
    expect(daemon.detect).toHaveBeenCalledTimes(2);
    expect(daemon.detect).toHaveBeenLastCalledWith('http://127.0.0.1:28765');
  });

  it('sets inAppActions false on Windows', () => {
    const { controller } = createHarness({ platform: 'win32' });

    controller.init();

    expect(controller.getState().machine.daemon.inAppActions).toBe(false);
  });
});

describe('runCommand', () => {
  it('maps shell commands to module selection and settings toggles', async () => {
    const { controller } = createHarness();
    controller.init();

    await controller.runCommand({ type: 'select-module', module: 'machine' });
    expect(controller.getState().activeModule).toBe('machine');

    await controller.runCommand({ type: 'toggle-settings' });
    expect(controller.getState().settingsOpen).toBe(true);
  });
});

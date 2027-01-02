// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createUnknownDaemonSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { DEFAULT_SETTINGS } from '../shared/shell-contract';
import type {
  DesktopShellApi,
  ModuleId,
  SaveSettingsResponse,
  SettingsValues,
  ShellState,
} from '../shared/shell-contract';

afterEach(() => {
  cleanup();
});

function shellState(overrides: Partial<ShellState> = {}): ShellState {
  return {
    revision: 1,
    activeModule: 'chatroom',
    settingsOpen: false,
    settings: DEFAULT_SETTINGS,
    chatroom: { status: 'loading', targetUrl: DEFAULT_SETTINGS.chatroomUrl, error: null },
    machine: {
      view: { status: 'idle', targetUrl: DEFAULT_SETTINGS.daemonUrl, error: null },
      daemon: createUnknownDaemonSnapshot(DEFAULT_SETTINGS.daemonUrl, true),
      daemonAction: null,
    },
    ...overrides,
  };
}

type InitialState = ShellState | (() => Promise<ShellState>);

function createApi(initial: InitialState) {
  const listeners = new Set<(state: ShellState) => void>();
  const getState = vi.fn(() =>
    typeof initial === 'function' ? initial() : Promise.resolve(initial)
  );
  const setModule = vi.fn(async (_module: ModuleId) => undefined);
  const setSettingsOpen = vi.fn(async (_open: boolean) => undefined);
  const saveSettings = vi.fn(async (values: SettingsValues): Promise<SaveSettingsResponse> => ({
    ok: true,
    settings: values,
  }));
  const retryModule = vi.fn(async (_module: ModuleId) => undefined);
  const openMachineEntry = vi.fn(async () => undefined);
  const refreshDaemon = vi.fn(async () => undefined);
  const startDaemon = vi.fn(async () => undefined);
  const restartDaemon = vi.fn(async () => undefined);
  const updateDaemon = vi.fn(async () => undefined);
  const openExternal = vi.fn(async (_url: string) => undefined);
  const api: DesktopShellApi = {
    getState,
    onStateChanged: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setModule,
    setSettingsOpen,
    saveSettings,
    retryModule,
    openMachineEntry,
    refreshDaemon,
    startDaemon,
    restartDaemon,
    updateDaemon,
    openExternal,
  };
  const push = (next: ShellState) => {
    act(() => {
      for (const listener of listeners) listener(next);
    });
  };
  return { api, push, setModule, setSettingsOpen, retryModule, openMachineEntry };
}

const READY_CHATROOM: ShellState['chatroom'] = {
  status: 'ready',
  targetUrl: DEFAULT_SETTINGS.chatroomUrl,
  error: null,
};

describe('App surfaces', () => {
  it('shows the chatroom loading panel and the top chrome', async () => {
    const { api } = createApi(shellState());
    render(<App api={api} />);

    expect(
      await screen.findByRole('status', { name: 'Loading chatroom web app' })
    ).toBeInTheDocument();
    expect(screen.getByText('Loading chatroom web app…')).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_SETTINGS.chatroomUrl)).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Modules' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('shows the chatroom error panel and retries', async () => {
    const { api, retryModule } = createApi(
      shellState({
        chatroom: {
          status: 'error',
          targetUrl: DEFAULT_SETTINGS.chatroomUrl,
          error: { code: -102, description: 'ERR_CONNECTION_REFUSED' },
        },
      })
    );
    render(<App api={api} />);

    expect(
      await screen.findByRole('heading', { name: 'Chatroom web app is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getByText('ERR_CONNECTION_REFUSED (-102)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryModule).toHaveBeenCalledWith('chatroom');
  });

  it('renders no shell surface when the chatroom module is ready', async () => {
    const { api } = createApi(shellState({ chatroom: READY_CHATROOM }));
    render(<App api={api} />);

    expect(await screen.findByRole('navigation', { name: 'Modules' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('shows the machine launcher and opens the daemon entry', async () => {
    const { api, openMachineEntry } = createApi(
      shellState({ activeModule: 'machine', chatroom: READY_CHATROOM })
    );
    render(<App api={api} />);

    expect(await screen.findByRole('heading', { name: 'Machine' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Daemon local web UI/ }));
    expect(openMachineEntry).toHaveBeenCalledTimes(1);
  });

  it('shows the daemon loading panel for a loading machine module', async () => {
    const { api } = createApi(
      shellState({
        activeModule: 'machine',
        chatroom: READY_CHATROOM,
        machine: {
          view: { status: 'loading', targetUrl: DEFAULT_SETTINGS.daemonUrl, error: null },
          daemon: createUnknownDaemonSnapshot(DEFAULT_SETTINGS.daemonUrl, true),
          daemonAction: null,
        },
      })
    );
    render(<App api={api} />);

    expect(
      await screen.findByRole('status', { name: 'Loading daemon local web UI' })
    ).toBeInTheDocument();
    expect(screen.getByText('Loading daemon local web UI…')).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_SETTINGS.daemonUrl)).toBeInTheDocument();
  });

  it('shows the daemon error panel with the start command and retries', async () => {
    const { api, retryModule, setSettingsOpen } = createApi(
      shellState({
        activeModule: 'machine',
        chatroom: READY_CHATROOM,
        machine: {
          view: {
            status: 'error',
            targetUrl: DEFAULT_SETTINGS.daemonUrl,
            error: { code: -102, description: 'ERR_CONNECTION_REFUSED' },
          },
          daemon: createUnknownDaemonSnapshot(DEFAULT_SETTINGS.daemonUrl, true),
          daemonAction: null,
        },
      })
    );
    render(<App api={api} />);

    expect(
      await screen.findByRole('heading', { name: 'Daemon local web UI is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getByText('chatroom machine daemon start')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryModule).toHaveBeenCalledWith('machine');

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(setSettingsOpen).toHaveBeenCalledWith(true);
  });

  it('renders no shell surface when the machine view is ready', async () => {
    const { api } = createApi(
      shellState({
        activeModule: 'machine',
        chatroom: READY_CHATROOM,
        machine: {
          view: { status: 'ready', targetUrl: DEFAULT_SETTINGS.daemonUrl, error: null },
          daemon: createUnknownDaemonSnapshot(DEFAULT_SETTINGS.daemonUrl, true),
          daemonAction: null,
        },
      })
    );
    render(<App api={api} />);

    expect(await screen.findByRole('navigation', { name: 'Modules' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('shows the Settings surface when Settings is open and closes it from the top chrome', async () => {
    const { api, setSettingsOpen } = createApi(shellState({ settingsOpen: true }));
    render(<App api={api} />);

    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByLabelText('Chatroom web app URL')).toHaveValue(DEFAULT_SETTINGS.chatroomUrl);

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(setSettingsOpen).toHaveBeenCalledWith(false);
  });
});

describe('App state updates', () => {
  it('selects a module from the switcher', async () => {
    const { api, setModule } = createApi(shellState());
    render(<App api={api} />);

    const nav = await screen.findByRole('navigation', { name: 'Modules' });
    fireEvent.click(within(nav).getAllByRole('button')[1]);

    expect(setModule).toHaveBeenCalledWith('machine');
  });

  it('replaces the surface when a state change is pushed', async () => {
    const { api, push } = createApi(shellState());
    render(<App api={api} />);

    expect(
      await screen.findByRole('status', { name: 'Loading chatroom web app' })
    ).toBeInTheDocument();

    push(shellState({ revision: 2, activeModule: 'machine', chatroom: READY_CHATROOM }));

    expect(await screen.findByRole('heading', { name: 'Machine' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('does not let a late getState response overwrite a newer pushed revision', async () => {
    let resolveInitial: (state: ShellState) => void = () => undefined;
    const deferred = new Promise<ShellState>((resolve) => {
      resolveInitial = resolve;
    });
    const { api, push } = createApi(() => deferred);
    render(<App api={api} />);
    await act(async () => {
      await Promise.resolve();
    });

    push(shellState({ revision: 5, activeModule: 'machine', chatroom: READY_CHATROOM }));
    expect(await screen.findByRole('heading', { name: 'Machine' })).toBeInTheDocument();

    await act(async () => {
      resolveInitial(shellState({ revision: 1 }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole('heading', { name: 'Machine' })).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: 'Loading chatroom web app' })
    ).not.toBeInTheDocument();
  });

  it('returns focus to the Settings button when Settings closes onto a non-ready surface', async () => {
    const { api, push } = createApi(shellState({ revision: 2, settingsOpen: true }));
    render(<App api={api} />);

    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();

    push(shellState({ revision: 3, settingsOpen: false }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument()
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }));
  });
});

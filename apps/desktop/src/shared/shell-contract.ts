import { DAEMON_STATE_LABELS } from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonStatusSnapshot } from '@workspace/shared/domain/daemon-lifecycle';

import type { DaemonActionKind } from './daemon-contract';

export type {
  DaemonState,
  DaemonStatusSnapshot,
  PrerequisiteCheck,
} from '@workspace/shared/domain/daemon-lifecycle';

export type ModuleId = 'chatroom' | 'machine';
export type ModuleLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export type ModuleLoadError = { code: number; description: string };
export type ModuleViewState = {
  status: ModuleLoadStatus;
  targetUrl: string;
  error: ModuleLoadError | null;
};
export type SettingsValues = { chatroomUrl: string; daemonUrl: string };

export type ShellState = {
  revision: number;
  activeModule: ModuleId;
  settingsOpen: boolean;
  settings: SettingsValues;
  chatroom: {
    status: Exclude<ModuleLoadStatus, 'idle'>;
    targetUrl: string;
    error: ModuleLoadError | null;
  };
  machine: {
    view: ModuleViewState;
    daemon: DaemonStatusSnapshot;
    daemonAction: DaemonActionKind | null;
  };
};

export type UrlValidationCode = 'URL_EMPTY' | 'URL_MALFORMED' | 'URL_SCHEME_UNSUPPORTED';
export type UrlValidationResult =
  { ok: true; url: string } | { ok: false; code: UrlValidationCode; message: string };

export type SaveSettingsResponse =
  | { ok: true; settings: SettingsValues }
  | { ok: false; reason: 'invalid'; field: keyof SettingsValues; code: UrlValidationCode }
  | { ok: false; reason: 'write_failed'; code: 'SETTINGS_WRITE_FAILED' };

export const DEFAULT_SETTINGS: SettingsValues = {
  chatroomUrl: 'http://localhost:3000',
  daemonUrl: 'http://127.0.0.1:18765',
};
export const DAEMON_START_COMMAND = 'chatroom machine daemon start';
export const MODULE_AREA_TOP = 48;

export const DEFAULT_WINDOW = {
  width: 1280,
  height: 800,
  minWidth: 1024,
  minHeight: 640,
} as const;
export const COMPACT_BREAKPOINT = 1120;

export const URL_VALIDATION_MESSAGES: Record<UrlValidationCode, string> = {
  URL_EMPTY: 'Enter a URL.',
  URL_MALFORMED: 'Enter a valid URL, for example http://localhost:3000.',
  URL_SCHEME_UNSUPPORTED: 'Use an http:// or https:// URL.',
};

export const SHELL_COPY = {
  settingsButton: 'Settings',
  settingsTitle: 'Settings',
  settingsDescription:
    'Set the web address each module loads. Saving a changed URL reloads that module.',
  chatroomUrlLabel: 'Chatroom web app URL',
  daemonUrlLabel: 'Daemon local web UI URL',
  chatroomUrlHint: 'Default: http://localhost:3000',
  daemonUrlHint: 'Default: http://127.0.0.1:18765',
  save: 'Save',
  saving: 'Saving…',
  close: 'Close',
  saved: 'Saved',
  unsaved: 'Unsaved changes',
  saveFailed: 'Could not save settings.',
  loadingChatroom: 'Loading chatroom web app',
  loadingDaemon: 'Loading daemon local web UI',
  chatroomErrorTitle: 'Chatroom web app is unreachable',
  daemonErrorTitle: 'Daemon local web UI is unreachable',
  targetUrlLabel: 'Target URL',
  daemonGuidance: 'Run this command in a terminal, then select Retry.',
  copyCommand: 'Copy command',
  copied: 'Copied',
  copyFailed: 'Copy failed.',
  retry: 'Retry',
  openSettings: 'Open settings',
  launcherTitle: 'Machine',
  launcherDescription: 'Local tools served by processes on this machine.',
  daemonEntryTitle: 'Daemon local web UI',
  daemonEntryDescription: 'Logs, Event Stream and AI Gateway for the daemon on this machine.',
  daemon: {
    sectionLabel: 'Daemon status',
    checkAgain: 'Check again',
    checking: 'Checking…',
    checkedUrlLabel: 'Checked URL',
    prerequisitesLabel: 'Prerequisites',
    unknownValue: 'unknown',
    facts: {
      installedCli: 'Installed CLI',
      daemonVersion: 'Daemon version',
      latestCli: 'Latest CLI',
    },
    states: DAEMON_STATE_LABELS,
    actions: {
      start: 'Start daemon',
      restart: 'Restart daemon',
      update: 'Update chatroom CLI',
      retryStart: 'Retry start',
      retryRestart: 'Retry restart',
      retryUpdate: 'Retry update',
      starting: 'Starting…',
      restarting: 'Restarting…',
      updating: 'Updating…',
      downloadNode: 'Download Node.js',
      copyInstallCommand: 'Copy install command',
      copyLoginCommand: 'Copy login command',
      copyStartCommand: 'Copy start command',
    },
    confirm: {
      startTitle: 'Start the daemon?',
      startEffect: (cliVersion: string) =>
        `Starts the daemon from chatroom CLI ${cliVersion}. Registers this machine for your account. It restarts itself after a crash and keeps running after you close this app.`,
      restartTitle: 'Restart the daemon?',
      restartEffect: (cliVersion: string, pid: number | null) =>
        pid === null
          ? `Stops the running daemon and starts it again from chatroom CLI ${cliVersion}. The daemon local web UI is unavailable for a few seconds. It restarts itself after a crash.`
          : `Stops the running daemon (PID ${pid}) and starts it again from chatroom CLI ${cliVersion}. The daemon local web UI is unavailable for a few seconds. It restarts itself after a crash.`,
      updateTitle: 'Update the chatroom CLI?',
      updateEffect: (toVersion: string | null) =>
        toVersion === null
          ? 'Installs the latest chatroom-cli globally with npm, then restarts the daemon on the new version.'
          : `Installs chatroom-cli ${toVersion} globally with npm, then restarts the daemon on version ${toVersion}.`,
      confirm: 'Update and restart',
      cancel: 'Cancel',
    },
    restartNotice: {
      count: (count: number) =>
        `Restarted automatically ${count} ${count === 1 ? 'time' : 'times'}.`,
      lastRestart: (when: string) => `Last restart ${when}.`,
      lastRestartUnknown: 'Last restart time unknown.',
      streak: (consecutive: number, limit: number) =>
        `${consecutive} ${consecutive === 1 ? 'crash' : 'crashes'} in a row. After ${limit} in a row the daemon stops and shows the cause.`,
    },
    fallback: {
      startLabel: 'Start in a terminal',
      installLabel: 'Install in a terminal',
      updateLabel: 'Update in a terminal',
      guidance: 'Run this command in a terminal, then select Check again.',
    },
    supervisorStartingNote:
      'The chatroom supervisor is starting the daemon and retries it after a crash.',
    viewNotLoadedTitle: 'Daemon local web UI is not loaded',
  },
} as const;

export const IPC = {
  getState: 'desktop:get-shell-state',
  stateChanged: 'desktop:shell-state-changed',
  setModule: 'desktop:set-module',
  setSettingsOpen: 'desktop:set-settings-open',
  saveSettings: 'desktop:save-settings',
  retryModule: 'desktop:retry-module',
  openMachineEntry: 'desktop:open-machine-entry',
  refreshDaemon: 'desktop:refresh-daemon',
  startDaemon: 'desktop:start-daemon',
  restartDaemon: 'desktop:restart-daemon',
  updateDaemon: 'desktop:update-daemon',
  openExternal: 'desktop:open-external',
} as const;

export type ShellCommand =
  { type: 'select-module'; module: ModuleId } | { type: 'toggle-settings' };

export type ShellShortcutInput = {
  type: 'keyDown' | 'keyUp';
  key: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
};

export type DesktopDaemonApi = {
  refreshDaemon(): Promise<void>;
  startDaemon(): Promise<void>;
  restartDaemon(): Promise<void>;
  updateDaemon(): Promise<void>;
  openExternal(url: string): Promise<void>;
};

export type DesktopShellApi = DesktopDaemonApi & {
  getState(): Promise<ShellState>;
  onStateChanged(listener: (state: ShellState) => void): () => void;
  setModule(module: ModuleId): Promise<void>;
  setSettingsOpen(open: boolean): Promise<void>;
  saveSettings(values: SettingsValues): Promise<SaveSettingsResponse>;
  retryModule(module: ModuleId): Promise<void>;
  openMachineEntry(): Promise<void>;
};

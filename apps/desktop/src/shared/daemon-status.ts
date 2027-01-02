import {
  CHATROOM_CLI_INSTALL_COMMAND,
  getDaemonFallbackCommand,
} from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonFailureCode, PrerequisiteId } from '@workspace/shared/domain/daemon-lifecycle';

import type {
  DaemonActionKind,
  DaemonConfirmation,
  DaemonFallback,
  DaemonPrimaryAction,
  DaemonStateTone,
} from './daemon-contract';
import { SHELL_COPY } from './shell-contract';
import type { DaemonState, DaemonStatusSnapshot, PrerequisiteCheck } from './shell-contract';

const STATE_TONES: Record<DaemonState, DaemonStateTone> = {
  unknown: 'muted',
  not_installed: 'warning',
  installed_and_stopped: 'warning',
  running_and_current: 'success',
  running_and_update_available: 'warning',
  starting: 'info',
  updating: 'info',
  restarting: 'info',
  failed: 'error',
};

type FailedActionRow = {
  action: DaemonActionKind;
  label: string;
  flag: 'canStart' | 'canRestart' | 'canUpdate';
  includeNpm: boolean;
};

const FAILED_ACTIONS: Partial<Record<DaemonFailureCode, FailedActionRow>> = {
  RESTART_LIMIT_REACHED: {
    action: 'start',
    label: SHELL_COPY.daemon.actions.start,
    flag: 'canStart',
    includeNpm: false,
  },
  START_FAILED: {
    action: 'start',
    label: SHELL_COPY.daemon.actions.retryStart,
    flag: 'canStart',
    includeNpm: false,
  },
  START_TIMEOUT: {
    action: 'start',
    label: SHELL_COPY.daemon.actions.retryStart,
    flag: 'canStart',
    includeNpm: false,
  },
  RESTART_FAILED: {
    action: 'restart',
    label: SHELL_COPY.daemon.actions.retryRestart,
    flag: 'canRestart',
    includeNpm: false,
  },
  RESTART_TIMEOUT: {
    action: 'restart',
    label: SHELL_COPY.daemon.actions.retryRestart,
    flag: 'canRestart',
    includeNpm: false,
  },
  UPDATE_RESTART_FAILED: {
    action: 'restart',
    label: SHELL_COPY.daemon.actions.retryRestart,
    flag: 'canRestart',
    includeNpm: false,
  },
  UPDATE_NPM_NOT_AVAILABLE: {
    action: 'update',
    label: SHELL_COPY.daemon.actions.retryUpdate,
    flag: 'canUpdate',
    includeNpm: true,
  },
  UPDATE_VERSION_CHECK_FAILED: {
    action: 'update',
    label: SHELL_COPY.daemon.actions.retryUpdate,
    flag: 'canUpdate',
    includeNpm: true,
  },
  UPDATE_INSTALL_FAILED: {
    action: 'update',
    label: SHELL_COPY.daemon.actions.retryUpdate,
    flag: 'canUpdate',
    includeNpm: true,
  },
};

function copyWhenFallbackExists(snapshot: DaemonStatusSnapshot): DaemonPrimaryAction {
  return getDaemonFallbackCommand(snapshot) !== null ? { kind: 'copy' } : { kind: 'none' };
}

// fallow-ignore-next-line complexity
function prerequisitePrimary(
  snapshot: DaemonStatusSnapshot,
  includeNpm: boolean
): DaemonPrimaryAction {
  const order: PrerequisiteId[] = includeNpm
    ? ['node', 'npm', 'chatroom_cli', 'sign_in', 'daemon']
    : ['node', 'chatroom_cli', 'sign_in', 'daemon'];
  for (const id of order) {
    if (id === 'daemon' && snapshot.daemonUrlIssue === null) continue;
    const check = snapshot.prerequisites.find((row) => row.id === id);
    if (check === undefined || check.ok || check.action === null) continue;
    if (check.action.kind === 'copy_command') return { kind: 'copy' };
    return { kind: 'prerequisite', prerequisiteId: check.id };
  }
  return { kind: 'none' };
}

// fallow-ignore-next-line complexity
function failedPrimary(snapshot: DaemonStatusSnapshot): DaemonPrimaryAction {
  const failure = snapshot.failure;
  if (failure === null) return { kind: 'none' };
  if (failure.code === 'PREREQUISITE_MISSING') return prerequisitePrimary(snapshot, false);
  if (failure.code === 'STOP_FAILED') return copyWhenFallbackExists(snapshot);
  const row = FAILED_ACTIONS[failure.code];
  if (row === undefined) return { kind: 'none' };
  if (!snapshot.inAppActions) return copyWhenFallbackExists(snapshot);
  if (snapshot.actions[row.flag]) {
    return { kind: 'in_app', action: row.action, label: row.label };
  }
  return prerequisitePrimary(snapshot, row.includeNpm);
}

// fallow-ignore-next-line complexity
export function isDaemonReachable(snapshot: DaemonStatusSnapshot): boolean {
  if (
    snapshot.state === 'running_and_current' ||
    snapshot.state === 'running_and_update_available'
  ) {
    return true;
  }
  return snapshot.state === 'failed' && snapshot.failure?.code === 'PREREQUISITE_MISSING';
}

export function getDaemonStateTone(state: DaemonState): DaemonStateTone {
  return STATE_TONES[state];
}

// fallow-ignore-next-line complexity
export function getDaemonPrimaryAction(
  snapshot: DaemonStatusSnapshot,
  daemonAction: DaemonActionKind | null
): DaemonPrimaryAction {
  if (daemonAction !== null) return { kind: 'in_flight', action: daemonAction };
  switch (snapshot.state) {
    case 'unknown':
    case 'starting':
    case 'updating':
    case 'restarting':
      return { kind: 'none' };
    case 'not_installed':
      return prerequisitePrimary(snapshot, false);
    case 'installed_and_stopped':
      if (!snapshot.inAppActions) return { kind: 'copy' };
      if (snapshot.actions.canStart) {
        return { kind: 'in_app', action: 'start', label: SHELL_COPY.daemon.actions.start };
      }
      return prerequisitePrimary(snapshot, false);
    case 'running_and_current':
      if (!snapshot.inAppActions) return { kind: 'none' };
      if (snapshot.actions.canRestart) {
        return { kind: 'in_app', action: 'restart', label: SHELL_COPY.daemon.actions.restart };
      }
      return prerequisitePrimary(snapshot, false);
    case 'running_and_update_available':
      if (!snapshot.inAppActions) return { kind: 'copy' };
      if (snapshot.actions.canUpdate) {
        return { kind: 'in_app', action: 'update', label: SHELL_COPY.daemon.actions.update };
      }
      return prerequisitePrimary(snapshot, true);
    case 'failed':
      return failedPrimary(snapshot);
  }
}

export function getDaemonFallback(snapshot: DaemonStatusSnapshot): DaemonFallback | null {
  const command = getDaemonFallbackCommand(snapshot);
  if (command === null) return null;
  const label =
    snapshot.state === 'not_installed'
      ? SHELL_COPY.daemon.fallback.installLabel
      : command === CHATROOM_CLI_INSTALL_COMMAND
        ? SHELL_COPY.daemon.fallback.updateLabel
        : SHELL_COPY.daemon.fallback.startLabel;
  return { label, command };
}

// fallow-ignore-next-line complexity
export function getDaemonConfirmation(
  snapshot: DaemonStatusSnapshot,
  action: DaemonActionKind
): DaemonConfirmation {
  const { confirm, actions } = SHELL_COPY.daemon;
  if (action === 'start') {
    return {
      title: confirm.startTitle,
      effect: confirm.startEffect(snapshot.cliVersion ?? ''),
      confirm:
        snapshot.state === 'failed' && snapshot.failure?.code !== 'RESTART_LIMIT_REACHED'
          ? actions.retryStart
          : actions.start,
    };
  }
  if (action === 'restart') {
    return {
      title: confirm.restartTitle,
      effect: confirm.restartEffect(snapshot.cliVersion ?? '', snapshot.daemonPid),
      confirm: snapshot.state === 'failed' ? actions.retryRestart : actions.restart,
    };
  }
  return {
    title: confirm.updateTitle,
    effect: confirm.updateEffect(snapshot.latestVersion),
    confirm: snapshot.state === 'failed' ? actions.retryUpdate : confirm.confirm,
  };
}

// fallow-ignore-next-line complexity
export function getPrerequisiteActionLabel(check: PrerequisiteCheck): string | null {
  const action = check.action;
  if (action === null) return null;
  if (action.kind === 'open_url') return SHELL_COPY.daemon.actions.downloadNode;
  if (action.kind === 'open_settings') return SHELL_COPY.openSettings;
  if (check.id === 'chatroom_cli') return SHELL_COPY.daemon.actions.copyInstallCommand;
  if (check.id === 'sign_in') return SHELL_COPY.daemon.actions.copyLoginCommand;
  return SHELL_COPY.daemon.actions.copyStartCommand;
}

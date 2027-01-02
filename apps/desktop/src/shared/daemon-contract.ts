import type { PrerequisiteId } from '@workspace/shared/domain/daemon-lifecycle';

export type DaemonActionKind = 'start' | 'restart' | 'update';
export type DaemonStateTone = 'muted' | 'warning' | 'success' | 'info' | 'error';
export type DaemonPrimaryAction =
  | { kind: 'none' }
  | { kind: 'in_flight'; action: DaemonActionKind }
  | { kind: 'in_app'; action: DaemonActionKind; label: string }
  | { kind: 'prerequisite'; prerequisiteId: PrerequisiteId }
  | { kind: 'copy' };
export type DaemonFallback = { label: string; command: string };
export type DaemonConfirmation = { title: string; effect: string; confirm: string };
export type DaemonSurfaceActions = {
  refresh(): void;
  start(): void;
  restart(): void;
  update(): void;
  openUrl(url: string): void;
  openSettings(): void;
};

import { MODULE_AREA_TOP } from './shell-contract';
import type { ModuleId, ModuleLoadError, ShellState } from './shell-contract';

export type ViewBounds = { x: number; y: number; width: number; height: number };

export type ShellSurface =
  | { kind: 'none' }
  | { kind: 'loading'; module: ModuleId; targetUrl: string }
  | { kind: 'error'; module: ModuleId; targetUrl: string; error: ModuleLoadError | null }
  | { kind: 'launcher' }
  | { kind: 'settings' };

export function computeModuleAreaBounds(contentWidth: number, contentHeight: number): ViewBounds {
  return {
    x: 0,
    y: MODULE_AREA_TOP,
    width: contentWidth,
    height: Math.max(0, contentHeight - MODULE_AREA_TOP),
  };
}

export function resolveVisibleModule(state: ShellState): ModuleId | null {
  if (state.settingsOpen) return null;
  if (state.activeModule === 'chatroom') {
    return state.chatroom.status === 'ready' ? 'chatroom' : null;
  }
  return state.machine.view.status === 'ready' ? 'machine' : null;
}

export function resolveShellSurface(state: ShellState): ShellSurface {
  if (state.settingsOpen) return { kind: 'settings' };
  if (state.activeModule === 'chatroom') {
    if (state.chatroom.status === 'loading') {
      return { kind: 'loading', module: 'chatroom', targetUrl: state.chatroom.targetUrl };
    }
    if (state.chatroom.status === 'error') {
      return {
        kind: 'error',
        module: 'chatroom',
        targetUrl: state.chatroom.targetUrl,
        error: state.chatroom.error,
      };
    }
    return { kind: 'none' };
  }
  const view = state.machine.view;
  if (view.status === 'idle') return { kind: 'launcher' };
  if (view.status === 'loading')
    return { kind: 'loading', module: 'machine', targetUrl: view.targetUrl };
  if (view.status === 'error') {
    return { kind: 'error', module: 'machine', targetUrl: view.targetUrl, error: view.error };
  }
  return { kind: 'none' };
}

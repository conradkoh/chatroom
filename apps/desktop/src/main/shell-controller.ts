import { createUnknownDaemonSnapshot } from '@workspace/shared/domain/daemon-lifecycle';

import type { DaemonMonitor } from './daemon-monitor';
import type { ModuleViewHost } from './module-view-host';
import { SettingsWriteError } from './settings-store';
import type { SettingsStore } from './settings-store';
import type { DaemonActionKind } from '../shared/daemon-contract';
import { validateModuleUrl } from '../shared/module-url';
import type {
  ModuleId,
  ModuleLoadError,
  SaveSettingsResponse,
  SettingsValues,
  ShellCommand,
  ShellState,
} from '../shared/shell-contract';
import { computeModuleAreaBounds, resolveVisibleModule } from '../shared/shell-view';

export type ShellControllerDeps = {
  host: ModuleViewHost;
  store: SettingsStore;
  getContentSize(): { width: number; height: number };
  onChange(state: ShellState): void;
  daemon: DaemonMonitor;
  platform: NodeJS.Platform;
};

export class ShellController {
  private readonly host: ModuleViewHost;
  private readonly store: SettingsStore;
  private readonly getContentSize: () => { width: number; height: number };
  private readonly onChange: (state: ShellState) => void;
  private readonly daemon: DaemonMonitor;
  private readonly platform: NodeJS.Platform;
  private readonly pendingLoad = new Set<ModuleId>();
  private current: ShellState | null = null;

  constructor(deps: ShellControllerDeps) {
    this.host = deps.host;
    this.store = deps.store;
    this.getContentSize = deps.getContentSize;
    this.onChange = deps.onChange;
    this.daemon = deps.daemon;
    this.platform = deps.platform;
    this.daemon.subscribe((snapshot) => this.applyDaemonSnapshot(snapshot));
  }

  private get inAppActions(): boolean {
    return this.platform === 'darwin' || this.platform === 'linux';
  }

  private get state(): ShellState {
    if (this.current === null) throw new Error('ShellController is not initialised');
    return this.current;
  }

  init(): void {
    const settings = this.store.load();
    this.current = {
      revision: 0,
      activeModule: 'chatroom',
      settingsOpen: false,
      settings,
      chatroom: { status: 'loading', targetUrl: settings.chatroomUrl, error: null },
      machine: {
        view: { status: 'idle', targetUrl: settings.daemonUrl, error: null },
        daemon: createUnknownDaemonSnapshot(settings.daemonUrl, this.inAppActions),
        daemonAction: null,
      },
    };
    this.pendingLoad.add('chatroom');
    this.host.ensureView('chatroom');
    this.syncViews();
    this.host.load('chatroom', settings.chatroomUrl);
    this.onChange(this.state);
    void this.daemon.detect(settings.daemonUrl);
  }

  getState(): ShellState {
    return this.state;
  }

  async setModule(module: ModuleId): Promise<void> {
    if (this.state.activeModule === module && !this.state.settingsOpen) return;
    this.current = { ...this.state, activeModule: module, settingsOpen: false };
    this.syncViews();
    this.emitChange();
    if (resolveVisibleModule(this.state) === module) this.host.focus(module);
    if (module === 'machine') void this.daemon.detect(this.state.settings.daemonUrl);
  }

  async setSettingsOpen(open: boolean): Promise<void> {
    if (this.state.settingsOpen === open) return;
    this.current = { ...this.state, settingsOpen: open };
    this.syncViews();
    this.emitChange();
    const visible = resolveVisibleModule(this.state);
    if (!open && visible !== null) this.host.focus(visible);
  }

  async saveSettings(values: SettingsValues): Promise<SaveSettingsResponse> {
    const chatroom = validateModuleUrl(values.chatroomUrl);
    if (!chatroom.ok) {
      return { ok: false, reason: 'invalid', field: 'chatroomUrl', code: chatroom.code };
    }
    const daemon = validateModuleUrl(values.daemonUrl);
    if (!daemon.ok) {
      return { ok: false, reason: 'invalid', field: 'daemonUrl', code: daemon.code };
    }
    const validated: SettingsValues = { chatroomUrl: chatroom.url, daemonUrl: daemon.url };
    try {
      this.store.save(validated);
    } catch (error) {
      if (error instanceof SettingsWriteError) {
        return { ok: false, reason: 'write_failed', code: 'SETTINGS_WRITE_FAILED' };
      }
      throw error;
    }

    const state = this.state;
    const chatroomChanged = validated.chatroomUrl !== state.settings.chatroomUrl;
    const daemonChanged = validated.daemonUrl !== state.settings.daemonUrl;
    const machineLoading = daemonChanged && state.machine.view.status !== 'idle';

    let chatroomState = state.chatroom;
    if (chatroomChanged) {
      chatroomState = { status: 'loading', targetUrl: validated.chatroomUrl, error: null };
      this.pendingLoad.add('chatroom');
    }
    let machineState = state.machine;
    if (daemonChanged) {
      if (machineLoading) this.pendingLoad.add('machine');
      machineState = {
        view: machineLoading
          ? { status: 'loading', targetUrl: validated.daemonUrl, error: null }
          : { ...state.machine.view, targetUrl: validated.daemonUrl },
        daemon: createUnknownDaemonSnapshot(validated.daemonUrl, this.inAppActions),
        daemonAction: null,
      };
    }

    this.current = {
      ...state,
      settings: validated,
      chatroom: chatroomState,
      machine: machineState,
    };
    this.syncViews();
    this.emitChange();

    if (chatroomChanged) {
      this.host.ensureView('chatroom');
      this.host.load('chatroom', validated.chatroomUrl);
    }
    if (machineLoading) {
      this.host.ensureView('machine');
      this.host.load('machine', validated.daemonUrl);
    }
    if (daemonChanged) void this.daemon.detect(validated.daemonUrl);
    return { ok: true, settings: validated };
  }

  async retryModule(module: ModuleId): Promise<void> {
    const targetUrl =
      module === 'chatroom' ? this.state.settings.chatroomUrl : this.state.settings.daemonUrl;
    this.current =
      module === 'chatroom'
        ? { ...this.state, chatroom: { status: 'loading', targetUrl, error: null } }
        : {
            ...this.state,
            machine: {
              ...this.state.machine,
              view: { status: 'loading', targetUrl, error: null },
            },
          };
    this.pendingLoad.add(module);
    this.host.ensureView(module);
    this.syncViews();
    this.emitChange();
    this.host.load(module, targetUrl);
  }

  async openMachineEntry(): Promise<void> {
    if (this.state.machine.view.status !== 'idle') return;
    const targetUrl = this.state.settings.daemonUrl;
    this.current = {
      ...this.state,
      machine: {
        ...this.state.machine,
        view: { status: 'loading', targetUrl, error: null },
      },
    };
    this.pendingLoad.add('machine');
    this.host.ensureView('machine');
    this.syncViews();
    this.emitChange();
    this.host.load('machine', targetUrl);
  }

  async refreshDaemon(): Promise<void> {
    await this.daemon.detect(this.state.settings.daemonUrl);
  }

  async startDaemon(): Promise<void> {
    await this.runDaemonAction('start');
  }

  async restartDaemon(): Promise<void> {
    await this.runDaemonAction('restart');
  }

  async updateDaemon(): Promise<void> {
    await this.runDaemonAction('update');
  }

  private async runDaemonAction(action: DaemonActionKind): Promise<void> {
    const daemonUrl = this.state.settings.daemonUrl;
    this.current = {
      ...this.state,
      machine: { ...this.state.machine, daemonAction: action },
    };
    this.emitChange();
    try {
      if (action === 'start') await this.daemon.start(daemonUrl);
      else if (action === 'restart') await this.daemon.restart(daemonUrl);
      else await this.daemon.update(daemonUrl);
    } finally {
      this.current = {
        ...this.state,
        machine: { ...this.state.machine, daemonAction: null },
      };
      this.emitChange();
      // A daemon URL change during the action discarded its detect; run it now.
      if (this.state.settings.daemonUrl !== daemonUrl) {
        void this.daemon.detect(this.state.settings.daemonUrl);
      }
    }
  }

  private applyDaemonSnapshot(snapshot: ShellState['machine']['daemon']): void {
    if (this.current === null) return;
    // An action started before a daemon URL change must not replace the new URL's snapshot.
    if (snapshot.daemonUrl !== this.state.settings.daemonUrl) return;
    this.current = {
      ...this.state,
      machine: { ...this.state.machine, daemon: snapshot },
    };
    this.emitChange();
  }

  async runCommand(command: ShellCommand): Promise<void> {
    if (command.type === 'select-module') {
      await this.setModule(command.module);
      return;
    }
    await this.setSettingsOpen(!this.state.settingsOpen);
  }

  onLoadFinished(module: ModuleId): void {
    if (!this.pendingLoad.has(module)) return;
    this.pendingLoad.delete(module);
    if (module === 'chatroom') {
      this.current = {
        ...this.state,
        chatroom: { ...this.state.chatroom, status: 'ready', error: null },
      };
    } else {
      this.current = {
        ...this.state,
        machine: {
          ...this.state.machine,
          view: { ...this.state.machine.view, status: 'ready', error: null },
        },
      };
    }
    this.syncViews();
    this.emitChange();
    if (this.state.activeModule === module && !this.state.settingsOpen) {
      this.host.focus(module);
    }
  }

  onLoadFailed(module: ModuleId, error: ModuleLoadError): void {
    if (!this.pendingLoad.has(module) || error.code === -3) return;
    this.pendingLoad.delete(module);
    if (module === 'chatroom') {
      this.current = {
        ...this.state,
        chatroom: { ...this.state.chatroom, status: 'error', error },
      };
    } else {
      this.current = {
        ...this.state,
        machine: {
          ...this.state.machine,
          view: { ...this.state.machine.view, status: 'error', error },
        },
      };
    }
    this.syncViews();
    this.emitChange();
  }

  onResize(): void {
    this.syncViews();
  }

  private syncViews(): void {
    const { width, height } = this.getContentSize();
    this.host.setBounds(computeModuleAreaBounds(width, height));
    const visible = resolveVisibleModule(this.state);
    this.host.setVisible(visible);
    if (visible === null) this.host.focusHostRenderer();
  }

  private emitChange(): void {
    this.current = { ...this.state, revision: this.state.revision + 1 };
    this.onChange(this.state);
  }
}

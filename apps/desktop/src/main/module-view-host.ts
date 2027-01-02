import type { ModuleId, ModuleLoadError, ShellShortcutInput } from '../shared/shell-contract';
import type { ViewBounds } from '../shared/shell-view';

export type ModuleViewHostEvents = {
  onLoadFinished(module: ModuleId): void;
  onLoadFailed(module: ModuleId, error: ModuleLoadError): void;
  onShortcutInput(input: ShellShortcutInput): void;
};

export interface ModuleViewHost {
  ensureView(module: ModuleId): void;
  load(module: ModuleId, url: string): void;
  setBounds(bounds: ViewBounds): void;
  setVisible(visibleModule: ModuleId | null): void;
  focus(module: ModuleId): void;
  focusHostRenderer(): void;
  readChatroomUserId(): Promise<string | null>;
}

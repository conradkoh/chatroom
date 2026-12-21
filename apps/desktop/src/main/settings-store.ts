import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { validateModuleUrl } from '../shared/module-url';
import { DEFAULT_SETTINGS } from '../shared/shell-contract';
import type { SettingsValues } from '../shared/shell-contract';

export interface SettingsStore {
  load(): SettingsValues;
  save(values: SettingsValues): void; // throws SettingsWriteError
}

export class SettingsWriteError extends Error {
  constructor() {
    super('SETTINGS_WRITE_FAILED');
    this.name = 'SettingsWriteError';
  }
}

export function createFileSettingsStore(userDataDir: string): SettingsStore {
  const filePath = join(userDataDir, 'settings', 'settings.json');
  return {
    load() {
      try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        const chatroom =
          typeof raw.chatroomUrl === 'string' ? validateModuleUrl(raw.chatroomUrl) : null;
        const daemon = typeof raw.daemonUrl === 'string' ? validateModuleUrl(raw.daemonUrl) : null;
        return {
          chatroomUrl: chatroom?.ok ? chatroom.url : DEFAULT_SETTINGS.chatroomUrl,
          daemonUrl: daemon?.ok ? daemon.url : DEFAULT_SETTINGS.daemonUrl,
        };
      } catch {
        return { ...DEFAULT_SETTINGS };
      }
    },
    save(values) {
      try {
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, `${JSON.stringify({ version: 1, ...values }, null, 2)}\n`, 'utf8');
      } catch {
        throw new SettingsWriteError();
      }
    },
  };
}

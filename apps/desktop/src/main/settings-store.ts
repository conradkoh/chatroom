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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the trimmed URL when the stored value is a valid module URL, else null. */
function readUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const result = validateModuleUrl(value);
  return result.ok ? result.url : null;
}

export function createFileSettingsStore(userDataDir: string): SettingsStore {
  const filePath = join(userDataDir, 'settings', 'settings.json');
  return {
    load() {
      try {
        const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!isRecord(raw)) return { ...DEFAULT_SETTINGS };
        return {
          chatroomUrl: readUrl(raw.chatroomUrl) ?? DEFAULT_SETTINGS.chatroomUrl,
          daemonUrl: readUrl(raw.daemonUrl) ?? DEFAULT_SETTINGS.daemonUrl,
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

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createFileSettingsStore, SettingsWriteError } from './settings-store';
import { DEFAULT_SETTINGS } from '../shared/shell-contract';

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'desktop-settings-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

function settingsFile(): string {
  return join(userDataDir, 'settings', 'settings.json');
}

function writeRawSettings(content: string): void {
  mkdirSync(join(userDataDir, 'settings'), { recursive: true });
  writeFileSync(settingsFile(), content, 'utf8');
}

describe('createFileSettingsStore', () => {
  it('returns the defaults when the file is missing', () => {
    expect(createFileSettingsStore(userDataDir).load()).toEqual(DEFAULT_SETTINGS);
  });

  it('returns the defaults when the file is corrupt', () => {
    writeRawSettings('{ not json');
    expect(createFileSettingsStore(userDataDir).load()).toEqual(DEFAULT_SETTINGS);
  });

  it.each(['null', '"http://localhost:3000"', '[1]', '5'])(
    'returns the defaults when the file holds the non-object JSON value %j',
    (content) => {
      writeRawSettings(content);
      expect(createFileSettingsStore(userDataDir).load()).toEqual(DEFAULT_SETTINGS);
    }
  );

  it('falls back per field and keeps the other saved field', () => {
    writeRawSettings(
      JSON.stringify({ version: 1, chatroomUrl: 'not a url', daemonUrl: 'http://127.0.0.1:28765' })
    );
    expect(createFileSettingsStore(userDataDir).load()).toEqual({
      chatroomUrl: DEFAULT_SETTINGS.chatroomUrl,
      daemonUrl: 'http://127.0.0.1:28765',
    });
  });

  it('writes version 1 and both URLs with 2-space indent and a trailing newline', () => {
    const store = createFileSettingsStore(userDataDir);
    store.save({ chatroomUrl: 'http://localhost:4000', daemonUrl: 'http://127.0.0.1:28765' });

    const content = readFileSync(settingsFile(), 'utf8');
    expect(content).toBe(
      `${JSON.stringify(
        {
          version: 1,
          chatroomUrl: 'http://localhost:4000',
          daemonUrl: 'http://127.0.0.1:28765',
        },
        null,
        2
      )}\n`
    );
    expect(store.load()).toEqual({
      chatroomUrl: 'http://localhost:4000',
      daemonUrl: 'http://127.0.0.1:28765',
    });
  });

  it('throws SettingsWriteError when the settings path cannot be written', () => {
    writeFileSync(join(userDataDir, 'settings'), 'not a directory', 'utf8');
    const store = createFileSettingsStore(userDataDir);
    let thrown: unknown;
    try {
      store.save(DEFAULT_SETTINGS);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SettingsWriteError);
    expect((thrown as Error).message).toBe('SETTINGS_WRITE_FAILED');
  });
});

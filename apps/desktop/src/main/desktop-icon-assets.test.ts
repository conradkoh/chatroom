import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APP_ICON_FILENAME } from './app-icon';

const DESKTOP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEBAPP_ICON_PATH = path.join(DESKTOP_DIR, '../webapp/public/appicon-1024x1024.png');
const DESKTOP_ICON_PATH = path.join(DESKTOP_DIR, 'build/icon.png');
const BUILDER_CONFIG_PATH = path.join(DESKTOP_DIR, 'electron-builder.yml');

const PLATFORMS = ['mac', 'linux', 'win'] as const;

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('Expected a PNG file');
  }
  // PNG IHDR: width at byte 16, height at byte 20.
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Reads the first match of `field` in the indented block below the top-level key `key`. */
function readBlockField(config: string, key: string, field: RegExp): string | undefined {
  const lines = config.split(/\r?\n/);
  const start = lines.indexOf(`${key}:`);
  if (start === -1) return undefined;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length > 0 && !line.startsWith(' ')) break;
    const match = field.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

describe('desktop app icon assets', () => {
  it('is a copy of the webapp PWA icon at the same dimensions', () => {
    const webappIcon = readFileSync(WEBAPP_ICON_PATH);
    const desktopIcon = readFileSync(DESKTOP_ICON_PATH);

    expect(pngDimensions(desktopIcon)).toEqual(pngDimensions(webappIcon));
    expect(pngDimensions(desktopIcon)).toEqual({ width: 1024, height: 1024 });
    expect(desktopIcon.equals(webappIcon)).toBe(true);
  });

  it('sets an icon that resolves for macOS, Linux and Windows', () => {
    const config = readFileSync(BUILDER_CONFIG_PATH, 'utf8');

    for (const platform of PLATFORMS) {
      const icon = readBlockField(config, platform, /^ {2}icon:\s*(\S+)\s*$/);
      expect(icon, `${platform}.icon`).toBe('build/icon.png');
    }
    expect(existsSync(DESKTOP_ICON_PATH)).toBe(true);
  });

  it('ships the icon at the path that resolveAppIconPath reads when packaged', () => {
    const config = readFileSync(BUILDER_CONFIG_PATH, 'utf8');

    expect(readBlockField(config, 'extraResources', /^\s*(?:-\s+)?from:\s*(\S+)\s*$/)).toBe(
      'build/icon.png'
    );
    expect(readBlockField(config, 'extraResources', /^\s*(?:-\s+)?to:\s*(\S+)\s*$/)).toBe(
      APP_ICON_FILENAME
    );
  });
});

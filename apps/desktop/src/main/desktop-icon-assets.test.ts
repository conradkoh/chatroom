import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DESKTOP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEBAPP_ICON_PATH = path.join(DESKTOP_DIR, '../webapp/public/appicon-1024x1024.png');
const DESKTOP_ICON_PATH = path.join(DESKTOP_DIR, 'build/icon.png');
const BUILDER_CONFIG_PATH = path.join(DESKTOP_DIR, 'electron-builder.yml');

const PLATFORMS = ['mac', 'linux', 'win'] as const;

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('Expected a PNG file');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function readPlatformIcon(
  config: string,
  platform: (typeof PLATFORMS)[number]
): string | undefined {
  const lines = config.split(/\r?\n/);
  const start = lines.indexOf(`${platform}:`);
  if (start === -1) return undefined;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length > 0 && !line.startsWith(' ')) break;
    const match = /^ {2}icon:\s*(\S+)\s*$/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

function readExtraResourceSource(config: string): string | undefined {
  const lines = config.split(/\r?\n/);
  const start = lines.indexOf('extraResources:');
  if (start === -1) return undefined;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length > 0 && !line.startsWith(' ')) break;
    const match = /^\s+- from:\s*(\S+)\s*$/.exec(line);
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
      const icon = readPlatformIcon(config, platform);
      expect(icon, `${platform}.icon`).toBe('build/icon.png');
      expect(existsSync(path.join(DESKTOP_DIR, icon ?? '')), `${platform}.icon file`).toBe(true);
    }
  });

  it('ships the icon in the packaged resources', () => {
    const config = readFileSync(BUILDER_CONFIG_PATH, 'utf8');
    const source = readExtraResourceSource(config);

    expect(source).toBe('build/icon.png');
    expect(existsSync(path.join(DESKTOP_DIR, source ?? ''))).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';

import { shortcutToCommand } from './shortcuts';

describe('shortcutToCommand', () => {
  it('maps Cmd+1 and Cmd+2 on macOS', () => {
    expect(shortcutToCommand({ type: 'keyDown', key: '1', meta: true }, 'darwin')).toEqual({
      type: 'select-module',
      module: 'chatroom',
    });
    expect(shortcutToCommand({ type: 'keyDown', key: '2', meta: true }, 'darwin')).toEqual({
      type: 'select-module',
      module: 'machine',
    });
  });

  it('maps Ctrl+1, Ctrl+2 and Ctrl+, on other platforms', () => {
    expect(shortcutToCommand({ type: 'keyDown', key: '1', control: true }, 'linux')).toEqual({
      type: 'select-module',
      module: 'chatroom',
    });
    expect(shortcutToCommand({ type: 'keyDown', key: '2', control: true }, 'linux')).toEqual({
      type: 'select-module',
      module: 'machine',
    });
    expect(shortcutToCommand({ type: 'keyDown', key: ',', control: true }, 'win32')).toEqual({
      type: 'toggle-settings',
    });
  });

  it('ignores the opposite primary modifier', () => {
    expect(shortcutToCommand({ type: 'keyDown', key: '1', control: true }, 'darwin')).toBeNull();
    expect(shortcutToCommand({ type: 'keyDown', key: '2', meta: true }, 'linux')).toBeNull();
  });

  it('ignores Alt and Shift', () => {
    expect(
      shortcutToCommand({ type: 'keyDown', key: '1', meta: true, shift: true }, 'darwin')
    ).toBeNull();
    expect(
      shortcutToCommand({ type: 'keyDown', key: '1', meta: true, alt: true }, 'darwin')
    ).toBeNull();
  });

  it('ignores keyUp and unrelated keys', () => {
    expect(shortcutToCommand({ type: 'keyUp', key: '1', meta: true }, 'darwin')).toBeNull();
    expect(shortcutToCommand({ type: 'keyDown', key: 'Escape' }, 'darwin')).toBeNull();
    expect(shortcutToCommand({ type: 'keyDown', key: 'Enter' }, 'darwin')).toBeNull();
    expect(shortcutToCommand({ type: 'keyDown', key: '3', meta: true }, 'darwin')).toBeNull();
  });
});

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveAppIconPath } from './app-icon';

describe('resolveAppIconPath', () => {
  it('loads the icon from build/ in development', () => {
    expect(
      resolveAppIconPath({
        isPackaged: false,
        appPath: path.join(path.sep, 'workspace', 'apps', 'desktop'),
        resourcesPath: path.join(path.sep, 'electron', 'resources'),
      })
    ).toBe(path.join(path.sep, 'workspace', 'apps', 'desktop', 'build', 'icon.png'));
  });

  it('loads the icon from the resources folder when packaged', () => {
    expect(
      resolveAppIconPath({
        isPackaged: true,
        appPath: path.join(path.sep, 'app', 'app.asar'),
        resourcesPath: path.join(path.sep, 'app', 'resources'),
      })
    ).toBe(path.join(path.sep, 'app', 'resources', 'icon.png'));
  });
});

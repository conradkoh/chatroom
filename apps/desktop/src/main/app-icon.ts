import path from 'node:path';

const APP_ICON_FILE = 'icon.png';

export function resolveAppIconPath(options: {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
}): string {
  return options.isPackaged
    ? path.join(options.resourcesPath, APP_ICON_FILE)
    : path.join(options.appPath, 'build', APP_ICON_FILE);
}

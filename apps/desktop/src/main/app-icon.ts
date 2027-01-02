import path from 'node:path';

/** File name of the desktop icon in the development build folder and in packaged resources. */
export const APP_ICON_FILENAME = 'icon.png';

/** Locations that decide where the desktop icon file lives. */
export interface AppIconLocation {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
}

export function resolveAppIconPath(location: AppIconLocation): string {
  return location.isPackaged
    ? path.join(location.resourcesPath, APP_ICON_FILENAME)
    : path.join(location.appPath, 'build', APP_ICON_FILENAME);
}

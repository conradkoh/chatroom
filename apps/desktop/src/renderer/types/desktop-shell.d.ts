import type { DesktopShellApi } from '../../shared/shell-contract';

declare global {
  interface Window {
    desktopShell: DesktopShellApi;
  }
}

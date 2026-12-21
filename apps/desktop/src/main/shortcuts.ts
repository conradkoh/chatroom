import type { ShellCommand, ShellShortcutInput } from '../shared/shell-contract';

export type ShortcutInput = ShellShortcutInput;

export function shortcutToCommand(
  input: ShortcutInput,
  platform: NodeJS.Platform
): ShellCommand | null {
  if (input.type !== 'keyDown') return null;
  const primary =
    platform === 'darwin'
      ? input.meta === true && input.control !== true
      : input.control === true && input.meta !== true;
  if (!primary || input.alt === true || input.shift === true) return null;
  if (input.key === '1') return { type: 'select-module', module: 'chatroom' };
  if (input.key === '2') return { type: 'select-module', module: 'machine' };
  if (input.key === ',') return { type: 'toggle-settings' };
  return null;
}

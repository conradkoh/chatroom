import { useEffect } from 'react';

import type { AppTab } from '../lib/app-url';

export function isMacPlatform(
  nav: Pick<Navigator, 'platform'> | undefined = typeof navigator === 'undefined'
    ? undefined
    : navigator
): boolean {
  return nav?.platform.toUpperCase().includes('MAC') ?? false;
}

export function getAIGatewayShortcutLabel(isMac: boolean): string {
  return isMac ? '⌘⇧P' : 'Ctrl+Shift+P';
}

export function isAIGatewayShortcut(
  event: Pick<
    KeyboardEvent,
    'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing' | 'repeat'
  >,
  isMac: boolean
): boolean {
  if (event.isComposing || event.repeat) return false;
  if (!event.shiftKey || event.key.toLowerCase() !== 'p' || event.altKey) return false;
  if (isMac) return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

export function useAIGatewayShortcut(input: {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
}): void {
  const { activeTab, setActiveTab } = input;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isAIGatewayShortcut(event, isMacPlatform())) return;
      event.preventDefault();
      if (activeTab === 'ai-gateway') return;
      setActiveTab('ai-gateway');
      window.setTimeout(() => {
        document.getElementById('ai-gateway-heading')?.focus();
      }, 0);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, setActiveTab]);
}

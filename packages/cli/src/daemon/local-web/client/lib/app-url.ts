export type AppTab = 'logs' | 'event-stream' | 'ai-gateway';

export function readTabFromSearch(search: string): AppTab {
  const sp = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const tab = sp.get('tab');
  if (tab === 'event-stream') return 'event-stream';
  if (tab === 'ai-gateway') return 'ai-gateway';
  return 'logs';
}

export function readChatroomIdFromSearch(search: string): string | undefined {
  const sp = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return sp.get('chatroomId') ?? undefined;
}

function buildUrlWithParams(updates: {
  tab: AppTab;
  chatroomId?: string | null | undefined;
}): string {
  const sp = new URLSearchParams(window.location.search);
  sp.set('tab', updates.tab);
  if (updates.chatroomId !== undefined) {
    if (updates.chatroomId) sp.set('chatroomId', updates.chatroomId);
    else sp.delete('chatroomId');
  }
  const qs = sp.toString();
  return `${window.location.pathname}${qs ? `?${qs}` : ''}`;
}

export function buildAppUrl(tab: AppTab): string {
  return buildUrlWithParams({ tab });
}

export function pushAppUrlParams(updates: {
  tab: AppTab;
  chatroomId?: string | null | undefined;
}): void {
  window.history.pushState(null, '', buildUrlWithParams(updates));
}

export function replaceAppUrlParams(updates: {
  tab?: AppTab | undefined;
  chatroomId?: string | null | undefined;
}): void {
  const sp = new URLSearchParams(window.location.search);
  if (updates.tab !== undefined) {
    if (updates.tab === 'event-stream') sp.set('tab', 'event-stream');
    else if (updates.tab === 'ai-gateway') sp.set('tab', 'ai-gateway');
    else sp.delete('tab');
  }
  if (updates.chatroomId !== undefined) {
    if (updates.chatroomId) sp.set('chatroomId', updates.chatroomId);
    else sp.delete('chatroomId');
  }
  const qs = sp.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
}

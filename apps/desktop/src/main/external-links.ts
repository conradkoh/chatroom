export type NavigationDecision = 'allow' | 'open-external' | 'ignore';

export function classifyNavigation(moduleOrigin: string, targetUrl: string): NavigationDecision {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return 'ignore';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'ignore';
  return parsed.origin === moduleOrigin ? 'allow' : 'open-external';
}

export function classifyWindowOpen(targetUrl: string): NavigationDecision {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return 'ignore';
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? 'open-external' : 'ignore';
}

function envSlugFromHost(host: string): string {
  if (host === 'localhost' || host === '127.0.0.1') return 'local';
  const slug = host.split('.')[0].replace(/[^a-z0-9-]/g, '-');
  return slug || 'default';
}

export function resolveEnvSlug(convexUrl: string): string {
  try {
    return envSlugFromHost(new URL(convexUrl).hostname.toLowerCase());
  } catch {
    return 'default';
  }
}

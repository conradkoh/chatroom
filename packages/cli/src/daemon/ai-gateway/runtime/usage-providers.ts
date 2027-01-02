import { createOpencodeGoUsageProvider } from './opencode-go-usage.js';
import type { NodeHttpUpstream } from './upstream.js';
import type { UsageProviderRegistry } from './usage-report.js';
import type { StoredConnection } from '../config/schema.js';

export function createUsageProviderRegistry(upstream: NodeHttpUpstream): UsageProviderRegistry {
  const opencodeGo = createOpencodeGoUsageProvider(upstream);
  return {
    providers: [opencodeGo],
    // Config version 1 has no provider field. Every saved connection uses OpenCode Go.
    // A later optional provider field changes only this resolver.
    resolve: (_connection: StoredConnection) => opencodeGo,
  };
}

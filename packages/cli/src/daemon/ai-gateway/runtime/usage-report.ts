import type { StoredConnection } from '../config/schema.js';
import type {
  ConnectionUsageView,
  GatewayUsageReport,
  ProviderUsageView,
  UsageMeterView,
} from '../types.js';

export interface UsageProviderOutcomeOk {
  kind: 'ok';
  meters: UsageMeterView[];
  httpStatus?: number;
}

export type UsageProviderOutcome =
  | UsageProviderOutcomeOk
  | { kind: 'invalid_key'; httpStatus?: number; reason: string }
  | { kind: 'not_covered'; httpStatus?: number; reason: string }
  | { kind: 'unavailable'; httpStatus?: number; reason: string }
  | { kind: 'aborted' };

export interface UsageProvider {
  readonly id: string;
  readonly label: string;
  fetchUsage(input: {
    apiKey: string;
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<UsageProviderOutcome>;
}

export interface UsageProviderRegistry {
  readonly providers: readonly UsageProvider[];
  /** Provider that serves one stored connection. */
  resolve(connection: StoredConnection): UsageProvider;
}

export const DEFAULT_USAGE_TIMEOUT_MS = 5000;

interface ProbedConnection {
  connection: StoredConnection;
  provider: UsageProvider;
  outcome: UsageProviderOutcome;
}

interface ProviderGroup {
  provider: UsageProvider;
  connections: ConnectionUsageView[];
}

function httpStatusField(httpStatus: number | undefined): { httpStatus?: number } {
  return httpStatus !== undefined ? { httpStatus } : {};
}

function toConnectionUsageView(
  connection: StoredConnection,
  outcome: UsageProviderOutcome
): ConnectionUsageView {
  const base = {
    connectionId: connection.id,
    label: connection.label,
    enabled: connection.enabled,
  };
  if (outcome.kind === 'ok') {
    return {
      ...base,
      status: 'ok',
      meters: outcome.meters.map((meter) => ({ ...meter })),
      ...httpStatusField(outcome.httpStatus),
    };
  }
  if (outcome.kind === 'aborted') {
    return { ...base, status: 'unavailable', meters: [], reason: 'Request aborted' };
  }
  return {
    ...base,
    status: outcome.kind,
    meters: [],
    ...httpStatusField(outcome.httpStatus),
    reason: outcome.reason,
  };
}

async function probeConnection(input: {
  connection: StoredConnection;
  registry: UsageProviderRegistry;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<ProbedConnection> {
  const { connection, registry, timeoutMs, signal } = input;
  const provider = registry.resolve(connection);
  try {
    const outcome = await provider.fetchUsage({
      apiKey: connection.apiKey,
      signal,
      timeoutMs,
    });
    return { connection, provider, outcome };
  } catch {
    const outcome: UsageProviderOutcome = signal.aborted
      ? { kind: 'aborted' }
      : { kind: 'unavailable', reason: 'Usage provider failed' };
    return { connection, provider, outcome };
  }
}

function groupByProvider(probed: readonly ProbedConnection[]): Map<string, ProviderGroup> {
  const groups = new Map<string, ProviderGroup>();
  for (const entry of probed) {
    const existing = groups.get(entry.provider.id);
    const view = toConnectionUsageView(entry.connection, entry.outcome);
    if (existing) {
      existing.connections.push(view);
      continue;
    }
    groups.set(entry.provider.id, { provider: entry.provider, connections: [view] });
  }
  return groups;
}

function registryProviderViews(
  registry: UsageProviderRegistry,
  groups: Map<string, ProviderGroup>,
  emitted: Set<string>
): ProviderUsageView[] {
  const views: ProviderUsageView[] = [];
  for (const provider of registry.providers) {
    const group = groups.get(provider.id);
    if (!group) continue;
    emitted.add(provider.id);
    views.push({
      providerId: provider.id,
      label: provider.label,
      connections: group.connections,
    });
  }
  return views;
}

function remainingProviderViews(
  groups: Map<string, ProviderGroup>,
  emitted: ReadonlySet<string>
): ProviderUsageView[] {
  const views: ProviderUsageView[] = [];
  for (const [providerId, group] of groups) {
    if (emitted.has(providerId)) continue;
    views.push({
      providerId,
      label: group.provider.label,
      connections: group.connections,
    });
  }
  return views;
}

function toProviderViews(
  registry: UsageProviderRegistry,
  groups: Map<string, ProviderGroup>
): ProviderUsageView[] {
  const emitted = new Set<string>();
  return [
    ...registryProviderViews(registry, groups, emitted),
    ...remainingProviderViews(groups, emitted),
  ];
}

/**
 * Read one usage outcome per saved connection in parallel and group the
 * results by provider. Never throws for an upstream failure.
 */
export async function collectGatewayUsage(input: {
  connections: readonly StoredConnection[];
  registry: UsageProviderRegistry;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<GatewayUsageReport> {
  const signal = input.signal ?? new AbortController().signal;
  const probed = await Promise.all(
    input.connections.map((connection) =>
      probeConnection({ connection, registry: input.registry, timeoutMs: input.timeoutMs, signal })
    )
  );
  const groups = groupByProvider(probed);
  return {
    fetchedAt: new Date().toISOString(),
    providers: toProviderViews(input.registry, groups),
  };
}

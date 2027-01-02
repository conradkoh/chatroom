import type { UsageMeterView } from '../types.js';
import type { NodeHttpUpstream, UpstreamUsageProbe } from './upstream.js';
import { parseResetTimestamp, sanitizeMeterName, sanitizeMeterStatus } from './usage-meter.js';
import type { UsageProvider, UsageProviderOutcome } from './usage-report.js';

// fallow-ignore-next-line unused-export
export const OPENCODE_GO_PROVIDER_ID = 'opencode-go';
// fallow-ignore-next-line unused-export
export const OPENCODE_GO_PROVIDER_LABEL = 'OpenCode Go';

const KNOWN_METER_ORDER = ['rolling', 'weekly', 'monthly'] as const;
const KNOWN_METER_NAMES: ReadonlySet<string> = new Set(KNOWN_METER_ORDER);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finitePercent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readStatus(value: unknown): string | undefined {
  return typeof value === 'string' ? sanitizeMeterStatus(value) : undefined;
}

function readResetTimestamp(meter: Record<string, unknown>): string | undefined {
  return parseResetTimestamp(meter.resetsAt ?? meter.resets_at);
}

function dropEmptyMeter(meter: UsageMeterView): UsageMeterView | undefined {
  const hasData =
    meter.status !== undefined || meter.percent !== undefined || meter.resetsAt !== undefined;
  return hasData ? meter : undefined;
}

function buildMeter(name: string, meter: Record<string, unknown>): UsageMeterView | undefined {
  const view: UsageMeterView = { name };
  const status = readStatus(meter.status);
  if (status !== undefined) view.status = status;
  const percent = finitePercent(meter.percent);
  if (percent !== undefined) view.percent = percent;
  const resetsAt = readResetTimestamp(meter);
  if (resetsAt !== undefined) view.resetsAt = resetsAt;
  return dropEmptyMeter(view);
}

function addMeter(byName: Map<string, UsageMeterView>, rawName: string, rawMeter: unknown): void {
  if (!isRecord(rawMeter)) return;
  const name = sanitizeMeterName(rawName);
  if (byName.has(name)) return;
  const meter = buildMeter(name, rawMeter);
  if (meter) byName.set(name, meter);
}

function collectMeters(usage: Record<string, unknown>): UsageMeterView[] {
  const byName = new Map<string, UsageMeterView>();
  for (const [rawName, rawMeter] of Object.entries(usage)) {
    addMeter(byName, rawName, rawMeter);
  }
  return [...byName.values()];
}

function orderMeters(meters: readonly UsageMeterView[]): UsageMeterView[] {
  const byName = new Map(meters.map((meter) => [meter.name, meter]));
  const known = KNOWN_METER_ORDER.flatMap((name) => {
    const meter = byName.get(name);
    return meter ? [meter] : [];
  });
  const unknown = meters.filter((meter) => !KNOWN_METER_NAMES.has(meter.name));
  return [...known, ...unknown];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function usageRecord(parsed: unknown): Record<string, unknown> | undefined {
  if (!isRecord(parsed)) return undefined;
  return isRecord(parsed.usage) ? parsed.usage : parsed;
}

/**
 * Parse a 2xx OpenCode Go usage body into an open meter list.
 * Returns undefined when the body or the meter list is unusable.
 */
// fallow-ignore-next-line unused-export
export function parseOpencodeGoUsageBody(bodyText: string): UsageMeterView[] | undefined {
  const usage = usageRecord(parseJson(bodyText));
  if (!usage) return undefined;
  const meters = collectMeters(usage);
  return meters.length > 0 ? orderMeters(meters) : undefined;
}

function networkErrorReason(code: string | undefined): string {
  return code ? `Network error (${code})` : 'Network error';
}

// fallow-ignore-next-line complexity
function classifyResponse(status: number, bodyText: string): UsageProviderOutcome {
  if (status >= 200 && status < 300) {
    const meters = parseOpencodeGoUsageBody(bodyText);
    if (!meters) {
      return { kind: 'unavailable', httpStatus: status, reason: 'Malformed usage response' };
    }
    return { kind: 'ok', meters, httpStatus: status };
  }
  if (status === 401) {
    return { kind: 'invalid_key', httpStatus: status, reason: 'Invalid API key (HTTP 401)' };
  }
  if (status === 403) {
    return {
      kind: 'not_covered',
      httpStatus: status,
      reason: 'Key is not covered by OpenCode Go (HTTP 403)',
    };
  }
  if (status === 429) {
    return {
      kind: 'unavailable',
      httpStatus: status,
      reason: 'Rate limited (HTTP 429)',
    };
  }
  if (status === 408 || status === 409 || status >= 500) {
    return { kind: 'unavailable', httpStatus: status, reason: `Upstream error (HTTP ${status})` };
  }
  return {
    kind: 'unavailable',
    httpStatus: status,
    reason: `Unexpected response (HTTP ${status})`,
  };
}

/** Map one upstream usage probe to a provider outcome. Never reads body text for 403. */
// fallow-ignore-next-line unused-export
export function classifyOpencodeGoUsage(input: {
  probe: UpstreamUsageProbe;
  timeoutMs: number;
}): UsageProviderOutcome {
  const { probe, timeoutMs } = input;
  if (probe.kind === 'aborted') return { kind: 'aborted' };
  if (probe.kind === 'timeout') {
    return { kind: 'unavailable', reason: `Timed out after ${timeoutMs} ms` };
  }
  if (probe.kind === 'network_error') {
    return { kind: 'unavailable', reason: networkErrorReason(probe.code) };
  }
  return classifyResponse(probe.status, probe.bodyText);
}

export function createOpencodeGoUsageProvider(upstream: NodeHttpUpstream): UsageProvider {
  return {
    id: OPENCODE_GO_PROVIDER_ID,
    label: OPENCODE_GO_PROVIDER_LABEL,
    fetchUsage: async ({ apiKey, signal, timeoutMs }) =>
      classifyOpencodeGoUsage({
        probe: await upstream.probeUsage(apiKey, { signal, timeoutMs }),
        timeoutMs,
      }),
  };
}

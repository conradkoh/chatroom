import {
  LOCAL_WEB_HEALTH_SERVICE,
  healthUrlFor,
  parseLocalWebHealth,
} from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonHealthView } from '@workspace/shared/domain/daemon-lifecycle';

export interface DaemonHealthProbe {
  probe(daemonUrl: string): Promise<DaemonHealthView>;
}

export type DaemonHealthFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 2_000;

function unreachableHealth(): DaemonHealthView {
  return { reachable: false, serviceMatched: false, version: null, pid: null };
}

function unreadableHealth(): DaemonHealthView {
  return { reachable: true, serviceMatched: false, version: null, pid: null };
}

function healthViewFromPayload(payload: unknown): DaemonHealthView {
  const body = parseLocalWebHealth(payload);
  if (body === null) return unreadableHealth();
  return {
    reachable: true,
    serviceMatched: body.service === LOCAL_WEB_HEALTH_SERVICE,
    version: body.version ?? null,
    pid: body.pid ?? null,
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Probes the daemon `/health` route with a short timeout. */
export function createDaemonHealthProbe(
  options: { fetchImpl?: DaemonHealthFetch; timeoutMs?: number } = {}
): DaemonHealthProbe {
  const fetchImpl: DaemonHealthFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    // fallow-ignore-next-line complexity
    async probe(daemonUrl) {
      const healthUrl = healthUrlFor(daemonUrl);
      if (healthUrl === null) return unreachableHealth();
      let response: Response;
      try {
        response = await fetchImpl(healthUrl, { signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        return unreachableHealth();
      }
      if (!response.ok) return unreadableHealth();
      return healthViewFromPayload(await readJson(response));
    },
  };
}

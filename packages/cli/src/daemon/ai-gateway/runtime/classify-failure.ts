import type { IncomingHttpHeaders } from 'node:http';

import type { FailureKind } from '../types.js';

export type ClassifiedOutcome =
  | { kind: 'success' }
  | { kind: 'connection_failure'; failureKind: FailureKind; detail?: string }
  | { kind: 'client_error' };

const QUOTA_MARKERS = [
  'gousagelimiterror',
  'entitlementerror',
  'freeusagelimiterror',
  'budgetlimiterror',
  'insufficient_quota',
  'usage_not_included',
  'billing_error',
  'creditlimitexceeded',
  'credit_limit_exceeded',
] as const;

const QUOTA_TEXT_PATTERN =
  /insufficient (?:quota|balance|credits?)|quota exceeded|quota has been exceeded|budget exceeded|usage[ _-]?limit|limit exhausted|out of credits|credit limit|credit balance|package expired|plan not included/i;

const AUTH_PATTERN =
  /invalid[_\s-]?api[_\s-]?key|incorrect api key|api key (?:is )?(?:invalid|revoked|expired)|revoked api key|authentication_error|permission_denied|permission_error|api_key_invalid/i;

function hasQuotaMarker(bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  if (QUOTA_MARKERS.some((marker) => lower.includes(marker))) return true;
  return QUOTA_TEXT_PATTERN.test(bodyText);
}

function connectionFailure(status: number, failureKind: FailureKind): ClassifiedOutcome {
  return { kind: 'connection_failure', failureKind, detail: `HTTP ${status}` };
}

/**
 * Pure HTTP classification for proxied opencode-go responses.
 * Reads status and body markers only; never a connection key.
 */
// fallow-ignore-next-line complexity
export function classifyGatewayResponse(
  status: number,
  _headers: IncomingHttpHeaders,
  bodyText: string
): ClassifiedOutcome {
  if (status >= 200 && status < 300) return { kind: 'success' };

  const connectionStatus =
    status === 400 ||
    status === 401 ||
    status === 402 ||
    status === 403 ||
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status >= 500;
  if (!connectionStatus) return { kind: 'client_error' };

  if (hasQuotaMarker(bodyText)) return connectionFailure(status, 'quota');
  if (status === 401) return connectionFailure(status, 'auth');
  if (status === 402) return connectionFailure(status, 'quota');
  if (status === 403) {
    if (AUTH_PATTERN.test(bodyText)) return connectionFailure(status, 'auth');
    return { kind: 'client_error' };
  }
  if (status === 429) return connectionFailure(status, 'rate_limit');
  if (status === 408 || status === 409 || status >= 500) {
    return connectionFailure(status, 'overload');
  }
  if (status === 400 && AUTH_PATTERN.test(bodyText)) {
    return connectionFailure(status, 'auth');
  }
  return { kind: 'client_error' };
}

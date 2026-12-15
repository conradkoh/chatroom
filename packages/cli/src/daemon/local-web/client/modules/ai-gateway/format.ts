import type { FailureKind } from './schemas';

import { formatLocalLogDateTime, formatLocalLogTime } from '@/lib/format-local-timestamp';

const FAILURE_KIND_LABELS: Record<FailureKind, string> = {
  rate_limit: 'Rate limit',
  quota: 'Quota exhausted',
  auth: 'Invalid key',
  overload: 'Provider overload',
  network: 'Network error',
};

export function formatFailureKind(kind: FailureKind | undefined): string {
  if (!kind) return 'Failure';
  return FAILURE_KIND_LABELS[kind];
}

function parseIso(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

export function formatGatewayTime(iso: string | undefined): string {
  const ms = parseIso(iso);
  return ms === undefined ? '' : formatLocalLogTime(ms);
}

export function formatGatewayDateTime(iso: string | undefined): string {
  const ms = parseIso(iso);
  return ms === undefined ? '' : formatLocalLogDateTime(ms);
}

export function formatSessionLabel(sessionKey: string | undefined): string {
  if (!sessionKey) return 'No session';
  return `Session ${sessionKey.slice(0, 8)}`;
}

export function formatCooldownLabel(cooldownUntil: string | undefined): string {
  const ms = parseIso(cooldownUntil);
  return ms === undefined ? 'Cooling down' : `Cooling down until ${formatLocalLogTime(ms)}`;
}

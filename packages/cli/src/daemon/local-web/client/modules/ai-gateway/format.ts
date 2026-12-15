import type {
  FailureKind,
  KeyCheckStatus,
  KeyRotationFailureKind,
  KeyRotationOutcome,
  TrafficOutcome,
} from './schemas';

import { formatLocalLogDateTime, formatLocalLogTime } from '@/lib/format-local-timestamp';

const FAILURE_KIND_LABELS: Record<FailureKind, string> = {
  rate_limit: 'Rate limit',
  quota: 'Quota exhausted',
  auth: 'Invalid key',
  overload: 'Provider overload',
  network: 'Network error',
};

const TRAFFIC_OUTCOME_LABELS: Record<TrafficOutcome, string> = {
  success: 'Success',
  failover_success: 'Failover success',
  all_failed: 'Failed',
  unconfigured: 'Unconfigured',
  client_error: 'Client error',
  aborted: 'Client cancelled',
};

const KEY_CHECK_STATUS_LABELS: Record<KeyCheckStatus, string> = {
  checking: 'Checking…',
  valid: 'Valid',
  invalid: 'Invalid key',
  rate_limited: 'Rate limited or exhausted',
  could_not_verify: 'Could not verify',
};

const KEY_ROTATION_FAILURE_KIND_LABELS: Record<KeyRotationFailureKind, string> = {
  rate_limit: 'Rate limit',
  quota: 'Exhausted',
};

const KEY_ROTATION_OUTCOME_LABELS: Record<KeyRotationOutcome, string> = {
  success: 'Succeeded',
  failure: 'Failed',
  no_next: 'No next connection',
};

export function formatKeyCheckStatus(status: KeyCheckStatus): string {
  return KEY_CHECK_STATUS_LABELS[status];
}

export function formatKeyRotationFailureKind(kind: KeyRotationFailureKind): string {
  return KEY_ROTATION_FAILURE_KIND_LABELS[kind];
}

export function formatKeyRotationOutcome(outcome: KeyRotationOutcome): string {
  return KEY_ROTATION_OUTCOME_LABELS[outcome];
}

export function formatTrafficOutcome(outcome: TrafficOutcome): string {
  return TRAFFIC_OUTCOME_LABELS[outcome];
}

export function formatLatency(ms: number): string {
  return `${Math.max(0, Math.round(ms))} ms`;
}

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

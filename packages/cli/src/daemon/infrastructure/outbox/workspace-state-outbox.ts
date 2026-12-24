import { openDurableCoalescingStateStore } from '../repository/coalescing-outbox/index.js';
import {
  createKeyedCoalescingStateOutboxRegistry,
  type KeyedCoalescingStateOutboxRegistry,
} from './lib/keyed-coalescing-state-outbox-registry.js';
import { isOutboxArgumentValidationError, type OutboxErrorLogger } from './lib/outbox-failure.js';
import { resolveOutboxDbPath } from './outbox-db-path.js';
import { workspaceStateUnitSchema } from './workspace-state-outbox-schema.js';
import type {
  WorkspaceStateKind,
  WorkspaceStateUnit,
} from '../../domain/entities/workspace-state-unit.js';

export type WorkspaceStateSendResult = { applied: boolean };
export type WorkspaceStateOutboxRegistry = KeyedCoalescingStateOutboxRegistry<
  WorkspaceStateUnit,
  WorkspaceStateSendResult
>;

/**
 * Delivery key for one (workingDir, kind) pair. The JSON tuple keeps the key
 * unambiguous for any path characters, and the kind is recoverable for per-kind throttling.
 * Constraint: keys are only produced here, so `decodeWorkspaceStateKey` assumes this format.
 */
export function encodeWorkspaceStateKey(workingDir: string, kind: WorkspaceStateKind): string {
  return JSON.stringify([workingDir, kind]);
}

/**
 * Typed as a `Record`, so adding a kind to `WorkspaceStateUnit` fails to compile until it is listed.
 */
const WORKSPACE_STATE_KIND_RECORD: Record<WorkspaceStateKind, true> = {
  head: true,
  worktree: true,
  upstream: true,
  remotes: true,
  pullRequests: true,
  checks: true,
  recentCommits: true,
  commands: true,
};

/** Every unit kind, exhaustive by construction. Used to fan a working directory out to its keys. */
export const WORKSPACE_STATE_KINDS: readonly WorkspaceStateKind[] = Object.keys(
  WORKSPACE_STATE_KIND_RECORD
) as WorkspaceStateKind[];

const WORKSPACE_STATE_KIND_SET: ReadonlySet<string> = new Set<string>(WORKSPACE_STATE_KINDS);

/**
 * Throws on any key that `encodeWorkspaceStateKey` could not have produced, so a corrupt
 * durable row fails loudly instead of being routed with an unknown kind.
 */
export function decodeWorkspaceStateKey(key: string): {
  workingDir: string;
  kind: WorkspaceStateKind;
} {
  const parsed = parseKeyTuple(key);
  const [workingDir, kind] = parsed ?? [];
  if (typeof workingDir !== 'string' || !isWorkspaceStateKind(kind)) {
    throw new Error(`Malformed workspace-state key: ${key}`);
  }
  return { workingDir, kind };
}

/** Returns the raw `[workingDir, kind]` pair, or null when the key is not a 2-element JSON array. */
function parseKeyTuple(key: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 2 ? parsed : null;
  } catch {
    return null;
  }
}

function isWorkspaceStateKind(value: unknown): value is WorkspaceStateKind {
  return typeof value === 'string' && WORKSPACE_STATE_KIND_SET.has(value);
}

/**
 * Argument-schema rejection and a commands-limit rejection will never succeed on retry,
 * so they are quarantined instead of retried forever.
 */
function isWorkspaceStatePermanentError(error: unknown): boolean {
  return (
    isOutboxArgumentValidationError(error) ||
    (error instanceof Error && /Too many commands/.test(error.message))
  );
}

export function createWorkspaceStateOutboxRegistry(
  machineId: string,
  createSend: (key: string) => (unit: WorkspaceStateUnit) => Promise<WorkspaceStateSendResult>,
  options: {
    /** Throttle per unit kind; each (workingDir, kind) pair is throttled independently. */
    minIntervalMsByKind: Record<WorkspaceStateKind, number>;
    retryDelayMs: number;
    maxRetryDelayMs: number;
    onError?: ((key: string, error: unknown) => void) | undefined;
    logger?: OutboxErrorLogger | undefined;
  }
): WorkspaceStateOutboxRegistry {
  return createKeyedCoalescingStateOutboxRegistry<WorkspaceStateUnit, WorkspaceStateSendResult>({
    store: openDurableCoalescingStateStore(resolveOutboxDbPath(machineId, 'workspace-state')),
    serialize: JSON.stringify,
    deserialize: (json) => workspaceStateUnitSchema.parse(JSON.parse(json)),
    createSend,
    resolveMinIntervalMs: (key) => options.minIntervalMsByKind[decodeWorkspaceStateKey(key).kind],
    retryDelayMs: options.retryDelayMs,
    maxRetryDelayMs: options.maxRetryDelayMs,
    onError: options.onError,
    logger: options.logger,
    isPermanentError: isWorkspaceStatePermanentError,
  });
}

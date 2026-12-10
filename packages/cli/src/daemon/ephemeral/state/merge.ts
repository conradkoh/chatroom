/**
 * Fleet reconciliation.
 *
 * Records describe what the daemon last wrote. The runtime describes what
 * Docker reports now. `mergeFleet` combines the two with the table below so
 * every container has one state and one cause.
 *
 * | record     | runtime | state     |
 * | ---------- | ------- | --------- |
 * | absent     | running | orphaned  |
 * | absent     | exited  | orphaned  |
 * | absent     | missing | filtered  |
 * | running    | running | running   |
 * | running    | exited  | stopped   |
 * | stopped    | running | running   |
 * | stopped    | exited  | stopped   |
 * | orphaned   | running | orphaned  |
 * | orphaned   | exited  | orphaned  |
 * | any        | missing | not-found |
 */

import { shortIdOf } from '../protocol.js';
import type { FleetStateView, FleetContainerView } from '../protocol.js';
import type { FleetRecord } from './state-store.js';
import type { FleetRuntimeContainer, RuntimeStatus } from '../runtime/runtime-port.js';

export type { RuntimeStatus } from '../runtime/runtime-port.js';

/** Resolve one record and one runtime status to a view state. */
// fallow-ignore-next-line unused-export, complexity
export function resolveState(
  record: FleetRecord | undefined,
  runtime: RuntimeStatus
): FleetStateView {
  if (record === undefined) {
    return runtime === 'missing' ? 'not-found' : 'orphaned';
  }
  if (runtime === 'missing') return 'not-found';
  if (record.recordedState === 'orphaned') return 'orphaned';
  return runtime === 'running' ? 'running' : 'stopped';
}

// fallow-ignore-next-line complexity
function causeOf(
  record: FleetRecord | undefined,
  state: FleetStateView
): FleetContainerView['cause'] {
  if (record === undefined) return 'unrecorded';
  if (state === 'not-found') return 'runtime';
  if (state === 'orphaned') return 'previous-daemon-run';
  if (state === 'stopped') {
    return record.recordedState === 'stopped' ? 'daemon-stop' : 'runtime';
  }
  return record.recordedState === 'stopped' ? 'runtime' : undefined;
}

/** Merge records with runtime containers into the list view. */
// fallow-ignore-next-line complexity
export function mergeFleet(
  records: Record<string, FleetRecord>,
  runtimes: FleetRuntimeContainer[],
  channel: string
): FleetContainerView[] {
  const views: FleetContainerView[] = [];
  const seen = new Set<string>();

  for (const runtime of runtimes) {
    seen.add(runtime.id);
    const record = records[runtime.id];
    const state = resolveState(record, runtime.status);
    if (state === 'not-found') continue;
    const cause = causeOf(record, state);
    views.push({
      id: runtime.id,
      shortId: shortIdOf(runtime.id),
      type: 'docker',
      state,
      image: record?.image ?? runtime.image,
      createdAt: record?.createdAt ?? runtime.createdAt,
      channel,
      ...(cause === undefined ? {} : { cause }),
    });
  }

  for (const record of Object.values(records)) {
    if (seen.has(record.id)) continue;
    views.push({
      id: record.id,
      shortId: shortIdOf(record.id),
      type: 'docker',
      state: 'not-found',
      image: record.image,
      createdAt: record.createdAt,
      channel,
      cause: 'runtime',
    });
  }

  views.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return views;
}

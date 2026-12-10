/**
 * The only writer of `ephemeral` command stdout.
 *
 * Machine-readable output goes to stdout as one JSON value. Text output is
 * human-facing. No renderer can print a credential because no view carries one.
 */

import type { OutputFormat } from './options.js';
import type {
  CreateView,
  DeleteView,
  FleetContainerView,
  PingView,
} from '../../daemon/ephemeral/protocol.js';
import { getVersion } from '../../version.js';

export function renderCreate(view: CreateView, format: OutputFormat): void {
  if (format === 'json') {
    console.log(JSON.stringify(view));
    return;
  }
  console.log(`✅ Created container ${view.shortId}`);
  console.log(`   ID: ${view.id}`);
  console.log(`   Image: ${view.image}`);
  console.log(`   State: ${view.state}`);
}

function listRow(view: FleetContainerView): string {
  return [
    view.id.padEnd(20),
    view.type.padEnd(7),
    view.state.padEnd(9),
    view.image.padEnd(26),
    view.createdAt.padEnd(26),
    view.channel,
  ].join(' ');
}

export function renderList(views: FleetContainerView[], format: OutputFormat): void {
  if (format === 'json') {
    console.log(JSON.stringify(views));
    return;
  }
  if (views.length === 0) {
    console.log('⚪ No fleet containers');
    return;
  }
  console.log(
    [
      'ID'.padEnd(20),
      'TYPE'.padEnd(7),
      'STATE'.padEnd(9),
      'IMAGE'.padEnd(26),
      'CREATED'.padEnd(26),
      'CHANNEL',
    ].join(' ')
  );
  for (const view of views) console.log(listRow(view));
}

export function renderPing(view: PingView): void {
  console.log(`✅ Container ${view.shortId} answered`);
  console.log(`   ID: ${view.containerId}`);
  console.log(`   Version: ${view.version}`);
  console.log(`   Image: ${view.image}`);
  console.log(`   Round trip: ${view.rttMs} ms`);
  if (view.versionMismatch) {
    console.log(
      `⚠️  Version mismatch: host ${getVersion()}, container ${view.version}. Rebuild the fleet image.`
    );
  }
}

export function renderDelete(view: DeleteView): void {
  console.log(`✅ Deleted container ${view.shortId}`);
  console.log(`   ID: ${view.containerId}`);
  console.log(
    view.removed === 'container'
      ? '   Result: container removed'
      : '   Result: stale record removed; the container was already gone'
  );
}

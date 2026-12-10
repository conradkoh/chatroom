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
  FleetMachineView,
  PingView,
} from '../../daemon/ephemeral/protocol.js';
import { getVersion } from '../../version.js';

export function renderCreate(view: CreateView, format: OutputFormat): void {
  if (format === 'json') {
    console.log(JSON.stringify(view));
    return;
  }
  console.log(`✅ Created ephemeral machine ${view.machineId}`);
  console.log(`   ID: ${view.runtimeId}`);
  console.log(`   Image: ${view.image}`);
  console.log(`   State: ${view.state}`);
}

function listRow(view: FleetMachineView): string {
  return [
    view.machineId.padEnd(20),
    view.type.padEnd(7),
    view.state.padEnd(9),
    view.image.padEnd(26),
    view.createdAt.padEnd(26),
    view.channel,
  ].join(' ');
}

export function renderList(views: FleetMachineView[], format: OutputFormat): void {
  if (format === 'json') {
    console.log(JSON.stringify(views));
    return;
  }
  if (views.length === 0) {
    console.log('⚪ No ephemeral machines');
    return;
  }
  console.log(
    [
      'MACHINE'.padEnd(20),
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
  console.log(`✅ Ephemeral machine ${view.machineId} answered`);
  console.log(`   ID: ${view.runtimeId}`);
  console.log(`   Version: ${view.version}`);
  console.log(`   Image: ${view.image}`);
  console.log(`   Round trip: ${view.rttMs} ms`);
  if (view.versionMismatch) {
    console.log(
      `⚠️  Version mismatch: host ${getVersion()}, ephemeral machine ${view.version}. Rebuild the fleet image.`
    );
  }
}

function backendLine(backend: DeleteView['backend']): string {
  switch (backend.status) {
    case 'deleted':
      return 'deleted';
    case 'pending':
      return 'pending — the daemon retries this automatically';
    case 'skipped':
      return `skipped — ${backend.reason}`;
  }
}

export function renderDelete(view: DeleteView): void {
  console.log(`✅ Deleted ephemeral machine ${view.machineId}`);
  console.log(`   ID: ${view.runtimeId}`);
  console.log(
    view.removed === 'docker-container'
      ? '   Result: Docker container removed'
      : '   Result: stale record removed; the Docker container was already gone'
  );
  console.log(`   Backend: ${backendLine(view.backend)}`);
}

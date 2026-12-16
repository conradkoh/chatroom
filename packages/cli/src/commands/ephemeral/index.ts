/**
 * `chatroom ephemeral` command handlers.
 *
 * The command group manages the local workspace host daemon for ephemeral
 * chatroom setup. No handler requires auth, a chatroom id, a role or a Convex
 * write.
 */

export { fleetDaemonStart } from './daemon-start.js';
export { fleetDaemonStop } from './daemon-stop.js';
export { fleetDaemonStatus } from './daemon-status.js';
export { fleetDaemonRun } from './daemon-run.js';

/**
 * `chatroom ephemeral` command handlers.
 *
 * The command group is additive and local. No handler requires auth, a
 * chatroom id, a role or a Convex write.
 */

export { fleetDaemonStart } from './daemon-start.js';
export { fleetDaemonStop } from './daemon-stop.js';
export { fleetDaemonStatus } from './daemon-status.js';
export { fleetDaemonRun } from './daemon-run.js';
export { machineCreate } from './machine-create.js';
export { machineList } from './machine-list.js';
export { machinePing } from './machine-ping.js';
export { machineDelete } from './machine-delete.js';
export { ephemeralProbe } from './probe.js';

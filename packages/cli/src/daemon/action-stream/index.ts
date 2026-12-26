/**
 * Public boundary of the machine action stream slice.
 *
 * Entry composes the slice from these factories; no other daemon core layer
 * imports it. Core services interact only through the shared
 * `MachineActionApplier` port in global domain entities.
 */

export { createConvexMachineActionStreamGateway } from './adapters/convex-machine-action-stream-gateway.js';
export { createScopedActionQueueStore } from './adapters/inbox-state-scoped-action-queue-store.js';
export { createMachineActionStreamFeed } from './adapters/machine-action-stream-feed.js';
export { createNodeMachineActionRuntime } from './adapters/node-machine-action-runtime.js';
export type { MachineActionStreamFeedPort } from './domain/entities/ports.js';
export type { ScopedActionDispatcher } from './domain/entities/scope-queue.js';
export { createMachineActionStreamApplier } from './domain/usecase/apply-machine-action-stream-entry.js';
export {
  createTaskChangeStreamApplier,
  type TaskChangeStreamHandler,
} from './domain/usecase/apply-task-change-stream-entry.js';
export { classifyMachineActionScope } from './domain/usecase/classify-machine-action-scope.js';
export { createScopedActionDispatcher } from './domain/usecase/dispatch-scoped-machine-actions.js';
export {
  createMachineActionStream,
  type MachineActionStream,
} from './domain/usecase/sync-machine-action-stream.js';

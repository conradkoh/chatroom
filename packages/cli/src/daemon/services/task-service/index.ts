// fallow-ignore-file unused-export unused-type

/**
 * Public boundary for task lifecycle and native task delivery operations.
 *
 * Callers should import task injection capabilities from this module rather
 * than reaching into the service implementation or delivery entrypoints.
 */
export {
  runNativeInjectionEffect,
  type NativeDeliverySessionHandles,
  type NativeInjectorAgentMgr,
  type NativeInjectorDeps,
} from './service/native-task-injector.js';
export {
  buildNativeInjectionPrompt,
  explainNativeDeliveryBlock,
  isNativeHarness,
  shouldDeliverNativeTask,
  type NativeDeliveryReadinessOptions,
} from '../../domain/usecase/native-task-injector-logic.js';
export {
  createTaskService,
  type HandoffWakeOutcome,
  type HandoffWakeSkipReason,
  type TaskService,
  type TaskServiceCompositionDependencies,
  type TaskServiceDeliveryConfirmation,
  type TaskServiceNotification,
} from './service/task-service.js';
export { createConvexNativeTaskDeliveryGateway } from './infrastructure/adapters/convex-native-task-delivery-gateway.js';
export {
  createStagedTaskDeliveryReader,
  type StagedTaskDeliveryReader,
} from './infrastructure/adapters/staged-task-delivery-reader.js';
export {
  createInMemoryTaskDeliverySnapshotStore,
  type InMemoryTaskDeliverySnapshotStoreOptions,
} from './infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
export type {
  TaskDeliverySnapshot,
  TaskDeliverySnapshotStats,
  TaskDeliverySnapshotStore,
} from './service/ports/task-delivery-snapshot.js';
export type { AssignedTaskLookupResult } from '../../domain/entities/assigned-task.js';
export {
  createTaskHandoffRepository,
  createInMemoryTaskHandoffRepository,
  type TaskHandoffRecord,
  type TaskHandoffRepository,
} from './infrastructure/repository/task-handoff-repository.js';
export { createTaskStateRepository } from './infrastructure/repository/task-state-repository.js';
export { createDaemonAuditPort } from './infrastructure/adapters/daemon-audit-port.js';
export {
  type NativeDeliveryDelivered,
  type NativeDeliveryExecution,
  type NativeDeliveryExecutors,
  NativeTaskDeliveryCoordinator,
} from './service/native-delivery/native-task-delivery-coordinator.js';

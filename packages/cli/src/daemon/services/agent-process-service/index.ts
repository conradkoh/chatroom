/**
 * Public boundary for agent-process lifecycle management.
 *
 * Callers should import from this module rather than reaching into the
 * service implementation or its infrastructure adapters.
 */
export * from './service/index.js';
export * from '../../domain/entities/agent-process.js';
export { createAgentProcessService } from './composition/agent-process-service.js';
// fallow-ignore-next-line unused-export
export {
  createAgentTaskStateService,
  createDurableActiveTaskStateStore,
} from './infrastructure/components/agent-task-state/index.js';
export { createAgentProcessCommandBus } from './infrastructure/adapters/agent-process-command-bus.js';
export * from '../../domain/usecase/native-turn-phase.js';
export * from './infrastructure/agent-process-manager.js';
export * from './infrastructure/execute-stop-targets-adapter.js';
export * from '../../infrastructure/local/harness/harness-activity-emitter.js';
export * from './infrastructure/stop-agent-confirmed-adapter.js';
export * from '../../infrastructure/local/process/orphan-process-tracker.js';
export * from './infrastructure/native-spawn-presence.js';

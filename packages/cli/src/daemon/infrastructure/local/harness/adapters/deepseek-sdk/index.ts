import { startDeepseekSdkHarnessWithDeps } from './deepseek-harness.js';
import { getMachineId } from '../../../../../../infrastructure/machine/storage.js';
import type { BoundHarnessFactory } from '../../../../../domain/entities/bound-harness.js';

export { createDeepseekSdkChunkExtractor } from './event-extractor.js';
// The machine-id lookup lives here, outside the harness module: the main-room
// service imports the harness from the service registry, which storage imports.
export const startDeepseekSdkHarness: BoundHarnessFactory = (config) =>
  startDeepseekSdkHarnessWithDeps(config, { getMachineId });

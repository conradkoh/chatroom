import type { AgentHarness } from '@workspace/backend/src/domain/entities/agent.js';

import { isNativeHarness } from './native-task-injector-logic.js';
import { createSpawnPrompt, type SpawnPrompt } from '../entities/spawn-prompt.js';

export interface NativeSpawnPolicy {
  deferInitialTurn: boolean;
  prompt: SpawnPrompt;
}

/** Native harnesses defer the first turn — session starts idle, tasks arrive via injection. */
function shouldDeferInitialTurn(harness: AgentHarness | undefined): boolean {
  return isNativeHarness(harness);
}

/** Single entry point: derive deferInitialTurn + bootstrap prompt for a harness spawn. */
export function resolveNativeSpawnPolicy(
  harness: AgentHarness | undefined,
  initMessage: string | undefined | null
): NativeSpawnPolicy {
  const deferInitialTurn = shouldDeferInitialTurn(harness);
  return {
    deferInitialTurn,
    prompt: createSpawnPrompt(initMessage, { nativeBootstrap: deferInitialTurn }),
  };
}

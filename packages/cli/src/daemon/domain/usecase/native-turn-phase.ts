import { AGENT_SLOT_STATE, type AgentSlotState } from '../entities/agent-slot.js';
import type { NativeTurnPhase } from '../entities/native-turn-phase.js';

export type { NativeTurnPhase } from '../entities/native-turn-phase.js';

/** Minimal slot capability needed by native turn lifecycle operations. */
export interface NativeTurnSlot {
  state: AgentSlotState;
  nativeTurnPhase?: NativeTurnPhase | undefined;
}

export function defaultNativeTurnPhase(): NativeTurnPhase {
  return 'idle';
}

/** Harness turn is complete — safe to inject the next task. */
// fallow-ignore-next-line unused-export
export function isNativeSlotIdleForDelivery(slot: NativeTurnSlot | undefined): boolean {
  if (slot?.state !== AGENT_SLOT_STATE.RUNNING) return false;
  return (slot.nativeTurnPhase ?? defaultNativeTurnPhase()) === 'idle';
}

export function setNativeTurnPhase(slot: NativeTurnSlot, phase: NativeTurnPhase): void {
  slot.nativeTurnPhase = phase;
}

import type { PromptRecordDeliveryHint } from '../../entities/prompt-record';
import type { AssignedTaskView } from '../machine/assigned-tasks-types';

/**
 * Additive delivery snapshot returned by `messages.handoff` when the caller
 * requests it and a target task is created.
 *
 * The snapshot is derived data built inside the same authoritative mutation:
 * the task view matches `getAssignedTaskForAction` and the prompt matches
 * `getTaskDeliveryPrompt` for the same task.
 */
export interface HandoffTargetDelivery {
  task: AssignedTaskView;
  prompt: {
    fullCliOutput: string;
    promptRecord?: PromptRecordDeliveryHint | undefined;
  };
}

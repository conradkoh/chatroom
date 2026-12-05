/**
 * Task intake guidance for native-integration harnesses (init system prompt).
 */

import { getNativeTokenActivityInProgressNote } from '../base/shared/token-activity-note';

export function getNativeTaskStartedPrompt(): string {
  return `### Start working

Entry-point roles receive user messages directly. ${getNativeTokenActivityInProgressNote()}`;
}

export function getNativeTaskStartedPromptForHandoffRecipient(): string {
  return `### Start Working

The task body contains your work description. Begin immediately.`;
}

import { appendMessages, pendingForMachine as messagesPendingForMachine } from './messages';
import { dequeueNext, setGenerating } from './queue';
import {
  associateOpenCodeSessionId,
  closeRun,
  getRun,
  markActive,
  markFailed,
  markIdle,
  pendingForMachine as runsPendingForMachine,
} from './runs';
import {
  beginAssistantTurn,
  bindTurnMessageId,
  finalizeAssistantTurn,
  markTurnProcessed,
} from './turns';

export const runs = {
  associateOpenCodeSessionId,
  closeRun,
  markIdle,
  markFailed,
  markActive,
  getRun,
  pendingForMachine: runsPendingForMachine,
};

export const messages = {
  appendMessages,
  pendingForMachine: messagesPendingForMachine,
};

export const turns = {
  beginAssistantTurn,
  bindTurnMessageId,
  finalizeAssistantTurn,
  markTurnProcessed,
};

export const queue = {
  setGenerating,
  dequeueNext,
};

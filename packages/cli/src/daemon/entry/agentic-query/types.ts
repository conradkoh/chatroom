import type { HarnessWorkerSession } from '../shared-harness/types.js';

/** Session identity and backend ports the agentic-query drains need. */
export interface AgenticQuerySubscriptionSession extends HarnessWorkerSession {
  machineId: string;
}

export type AgenticLastUsedConfig = {
  agent: string;
  model?: { providerID: string; modelID: string } | undefined;
};

export type AgenticPendingOpenSession = {
  kind: 'agentic-query';
  runId: string;
  workspaceId: string;
  harnessName: string;
  agenticQueryId: string;
  chatroomId: string;
  lastUsedConfig: AgenticLastUsedConfig;
};

export type AgenticPendingPromptSession = {
  kind: 'agentic-query';
  runId: string;
  workspaceId: string;
  harnessName: string;
  opencodeSessionId: string | undefined;
  agenticQueryId: string;
  chatroomId: string;
  lastUsedConfig: AgenticLastUsedConfig;
};

export type AgenticPendingMessage = {
  runId: string;
  content: string;
  seq: number;
};

export type AgenticPendingBatch = {
  sessions: AgenticPendingPromptSession[];
  messages: AgenticPendingMessage[];
};

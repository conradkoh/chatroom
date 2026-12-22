/**
 * Daemon wire-vocabulary parity guard.
 *
 * Pure domain entities mirror backend wire values so production domain code
 * never imports the backend. This test keeps the local copies aligned when the
 * backend vocabulary changes.
 */

import {
  AGENT_HARNESSES as BACKEND_AGENT_HARNESSES,
  AGENT_STOP_REASONS as BACKEND_STOP_REASONS,
  AgentStartReasonCode as BackendAgentStartReasonCode,
  DaemonStartReasonCode as BackendDaemonStartReasonCode,
} from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, it } from 'vitest';

import {
  AgentStartReasonCode,
  DaemonStartReasonCode,
} from '../domain/entities/agent-start-reason.js';
import { AGENT_STOP_REASONS } from '../domain/entities/agent-stop-reason.js';
import { AGENT_HARNESSES } from '../domain/entities/harness-shared-types.js';

describe('daemon wire vocabulary parity', () => {
  it('agent harnesses match the backend wire list', () => {
    expect([...AGENT_HARNESSES]).toEqual([...BACKEND_AGENT_HARNESSES]);
  });

  it('agent start reasons match the backend wire codes', () => {
    expect(AgentStartReasonCode).toEqual(BackendAgentStartReasonCode);
  });

  it('daemon start reasons match the backend wire codes', () => {
    expect(DaemonStartReasonCode).toEqual(BackendDaemonStartReasonCode);
  });

  it('agent stop reasons match the backend wire list', () => {
    expect([...AGENT_STOP_REASONS]).toEqual([...BACKEND_STOP_REASONS]);
  });
});

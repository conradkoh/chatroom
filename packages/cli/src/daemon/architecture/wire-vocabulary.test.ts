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
import { MACHINE_TASK_CHANGE_ORIGINS as BACKEND_TASK_CHANGE_ORIGINS } from '@workspace/backend/src/domain/entities/machine-task-change.js';
import {
  TASK_PROJECTION_APPLY_RESULTS as BACKEND_TASK_PROJECTION_APPLY_RESULTS,
  TASK_PROJECTION_STATUSES as BACKEND_TASK_PROJECTION_STATUSES,
  TASK_SYNC_FAILURE_ERROR_MAX_LENGTH as BACKEND_TASK_SYNC_FAILURE_ERROR_MAX_LENGTH,
  TASK_SYNC_FAILURE_REASONS as BACKEND_TASK_SYNC_FAILURE_REASONS,
  TASK_SYNC_FAILURE_STATES as BACKEND_TASK_SYNC_FAILURE_STATES,
} from '@workspace/backend/src/domain/entities/task-projection.js';
import { describe, expect, it } from 'vitest';

import {
  AgentStartReasonCode,
  DaemonStartReasonCode,
} from '../domain/entities/agent-start-reason.js';
import { AGENT_STOP_REASONS } from '../domain/entities/agent-stop-reason.js';
import { AGENT_HARNESSES } from '../domain/entities/harness-shared-types.js';
import { TASK_CHANGE_ORIGINS } from '../domain/entities/machine-action-stream.js';
import {
  TASK_PROJECTION_APPLY_RESULTS,
  TASK_PROJECTION_STATUSES,
  TASK_SYNC_FAILURE_REASONS,
  TASK_SYNC_FAILURE_STATES,
} from '../domain/entities/task-projection.js';
import { TASK_SYNC_FAILURE_ERROR_MAX_LENGTH } from '../infrastructure/outbox/lib/sync-failure-summary.js';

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

  it('task change origins match the backend wire list', () => {
    expect([...TASK_CHANGE_ORIGINS]).toEqual([...BACKEND_TASK_CHANGE_ORIGINS]);
  });

  it('task projection statuses match the backend wire list', () => {
    expect([...TASK_PROJECTION_STATUSES]).toEqual([...BACKEND_TASK_PROJECTION_STATUSES]);
  });

  it('task projection apply results match the backend wire list', () => {
    expect([...TASK_PROJECTION_APPLY_RESULTS]).toEqual([...BACKEND_TASK_PROJECTION_APPLY_RESULTS]);
  });

  it('task sync failure states match the backend wire list', () => {
    expect([...TASK_SYNC_FAILURE_STATES]).toEqual([...BACKEND_TASK_SYNC_FAILURE_STATES]);
  });

  it('task sync failure reasons match the backend wire list', () => {
    expect([...TASK_SYNC_FAILURE_REASONS]).toEqual([...BACKEND_TASK_SYNC_FAILURE_REASONS]);
  });

  it('task sync failure error maximum length matches the backend constant', () => {
    expect(TASK_SYNC_FAILURE_ERROR_MAX_LENGTH).toBe(BACKEND_TASK_SYNC_FAILURE_ERROR_MAX_LENGTH);
  });
});

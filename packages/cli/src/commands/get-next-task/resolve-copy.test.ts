/**
 * resolveGetNextTaskCopy — unit tests.
 *
 * The fake backend is the substituted port. The tests cover both ok, both
 * rejecting, a partial result, a backend refusal, and the kill switch. Both
 * texts share one warning at most.
 */

import { getNextTaskGuidance, getNextTaskReminder } from '@workspace/backend/prompts/cli/index.js';
import type {
  CliTemplateRequest,
  CliTemplateResponse,
} from '@workspace/backend/prompts/cli/templates/contract.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveGetNextTaskCopy } from './resolve-copy.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

const CONTRACT = { contractVersion: 1 } as const;

const errorSpy = vi.fn();

function warningCount(): number {
  return errorSpy.mock.calls.filter((call) => call.join(' ').includes('Using the bundled template'))
    .length;
}

function ok(text: string): CliTemplateResponse {
  return { ...CONTRACT, status: 'ok', text };
}

function backendWith(
  handler: (request: CliTemplateRequest) => Promise<CliTemplateResponse>
): CliTemplateBackend {
  return { fetchTemplate: handler };
}

beforeEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
  errorSpy.mockReset();
  vi.spyOn(console, 'error').mockImplementation(errorSpy);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveGetNextTaskCopy', () => {
  it('returns both backend texts when both ids return ok', async () => {
    const requests: CliTemplateRequest[] = [];
    const backend = backendWith(async (request) => {
      requests.push(request);
      return ok(`${request.id} text`);
    });

    const copy = await resolveGetNextTaskCopy(backend);

    expect(copy).toEqual({
      guidance: 'get-next-task.guidance text',
      reminder: 'get-next-task.reminder text',
    });
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.id).sort()).toEqual([
      'get-next-task.guidance',
      'get-next-task.reminder',
    ]);
    expect(warningCount()).toBe(0);
  });

  it('returns both bundled texts with one warning when both queries reject', async () => {
    const backend = backendWith(async () => {
      throw new Error('connect ECONNREFUSED');
    });

    const copy = await resolveGetNextTaskCopy(backend);

    expect(copy).toEqual({
      guidance: getNextTaskGuidance(),
      reminder: getNextTaskReminder(),
    });
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text for a none result and the backend text for the other id', async () => {
    const backend = backendWith(async (request) =>
      request.id === 'get-next-task.reminder'
        ? ok('backend reminder')
        : { ...CONTRACT, status: 'none' }
    );

    const copy = await resolveGetNextTaskCopy(backend);

    expect(copy).toEqual({
      guidance: getNextTaskGuidance(),
      reminder: 'backend reminder',
    });
    expect(warningCount()).toBe(1);
  });

  it('never throws for a backend refusal and falls back with one warning', async () => {
    const backend = backendWith(async (request) =>
      request.id === 'get-next-task.guidance'
        ? {
            ...CONTRACT,
            status: 'invalid',
            code: 'UNKNOWN_TEMPLATE',
            message: 'The backend does not know this id.',
          }
        : ok('backend reminder')
    );

    const copy = await resolveGetNextTaskCopy(backend);

    expect(copy).toEqual({
      guidance: getNextTaskGuidance(),
      reminder: 'backend reminder',
    });
    expect(warningCount()).toBe(1);
  });

  it('makes no backend call when CHATROOM_TEMPLATE_SOURCE is bundled', async () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'bundled';
    const fetchTemplate = vi.fn(async (request: CliTemplateRequest) => ok(`${request.id} text`));

    const copy = await resolveGetNextTaskCopy({ fetchTemplate });

    expect(copy).toEqual({
      guidance: getNextTaskGuidance(),
      reminder: getNextTaskReminder(),
    });
    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(warningCount()).toBe(0);
  });
});

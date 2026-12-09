/**
 * grounding view-template — Unit Tests
 *
 * The command is unauthenticated. A fake CliTemplateBackend proves the backend
 * text is printed; a rejecting backend proves the bundled fallback.
 */

import { viewGroundingTemplate } from '@workspace/backend/prompts/cli/grounding/view-template.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { printGroundingViewTemplate } from './view-template.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const contract = { contractVersion: 1 } as const;

function backendReturning(text: string): CliTemplateBackend {
  return { fetchTemplate: async () => ({ ...contract, status: 'ok', text }) };
}

const offlineBackend: CliTemplateBackend = {
  fetchTemplate: async () => {
    throw new Error('connect ECONNREFUSED');
  },
};

beforeEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

describe('printGroundingViewTemplate', () => {
  test('prints the text returned by the backend in one call and never exits', async () => {
    await printGroundingViewTemplate({ backend: backendReturning('# backend grounding template') });

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(stdout()).toBe('# backend grounding template');
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stderr()).toBe('');
  });

  test('falls back to the bundled grounding template and warns when the backend is unreachable', async () => {
    await printGroundingViewTemplate({ backend: offlineBackend });

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(viewGroundingTemplate());
    expect(stderr()).toContain('Using the bundled template');
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

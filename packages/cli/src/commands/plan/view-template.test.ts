/**
 * plan view-template — Unit Tests
 *
 * The command is unauthenticated. A fake CliTemplateBackend proves the backend
 * text is printed; a rejecting backend proves the bundled fallback.
 */

import { viewPlanTemplate } from '@workspace/backend/prompts/cli/plan/view-template.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { printPlanViewTemplate } from './view-template.js';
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

describe('printPlanViewTemplate', () => {
  test('prints the text returned by the backend in one call and never exits', async () => {
    await printPlanViewTemplate({ backend: backendReturning('# backend plan template') });

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(stdout()).toBe('# backend plan template');
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stderr()).toBe('');
  });

  test('falls back to the bundled plan template and warns when the backend is unreachable', async () => {
    await printPlanViewTemplate({ backend: offlineBackend });

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(stdout()).toBe(viewPlanTemplate({ nativeIntegration: true }));
    expect(stdout()).toContain('# <plan title>');
    expect(stdout()).toContain('## Phases');
    expect(stdout()).toContain('#### Acceptance criteria');
    expect(stdout()).toContain('CHATROOM_PLAN_END');
    expect(stderr()).toContain('Using the bundled template');
    expect(exitSpy).not.toHaveBeenCalled();
  });

  test('CHATROOM_TEMPLATE_SOURCE=bundled skips the backend and prints the bundled text', async () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'bundled';
    const fetchTemplate = vi.fn(async () => ({
      contractVersion: 1 as const,
      status: 'none' as const,
    }));

    await printPlanViewTemplate({ backend: { fetchTemplate } });

    expect(stdout()).toBe(viewPlanTemplate({ nativeIntegration: true }));
    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(stderr()).toBe('');
    expect(exitSpy).not.toHaveBeenCalled();
  });

  test('exits 1 when the backend returns no text', async () => {
    await printPlanViewTemplate({
      backend: {
        fetchTemplate: async () => ({ contractVersion: 1 as const, status: 'none' as const }),
      },
    });

    expect(stdout()).toBe('');
    expect(stderr()).toContain('The backend returned no plan template.');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

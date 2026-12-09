/**
 * resolveInitSectionText — unit tests.
 *
 * The fake backend is the substituted port. The tests cover the ok, none,
 * invalid-tag, refusal, rejection, and kill-switch cases, and assert one
 * warning at most.
 */

import { getInitSection6Template } from '@workspace/backend/prompts/cli/init/section6-template.js';
import type { CliTemplateResponse } from '@workspace/backend/prompts/cli/templates/contract.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveInitSectionText } from './resolve-section.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

const BUNDLED = getInitSection6Template();
const CONTRACT = { contractVersion: 1 } as const;

const errorSpy = vi.fn();

function backendReturning(value: CliTemplateResponse): CliTemplateBackend {
  return { fetchTemplate: async () => value };
}

function warningCount(): number {
  return errorSpy.mock.calls.filter((call) => call.join(' ').includes('Using the bundled template'))
    .length;
}

beforeEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
  errorSpy.mockReset();
  vi.spyOn(console, 'error').mockImplementation(errorSpy);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveInitSectionText', () => {
  it('returns the backend text when the query returns ok', async () => {
    const sentinel = '<chatroom>\n## CHATROOM INTEGRATION\n\nSENTINEL\n</chatroom>';

    const text = await resolveInitSectionText(
      backendReturning({ ...CONTRACT, status: 'ok', text: sentinel })
    );

    expect(text).toBe(sentinel);
    expect(warningCount()).toBe(0);
  });

  it('returns the bundled text with one warning for a none result', async () => {
    const text = await resolveInitSectionText(backendReturning({ ...CONTRACT, status: 'none' }));

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text with one warning when the backend text has no tags', async () => {
    const text = await resolveInitSectionText(
      backendReturning({ ...CONTRACT, status: 'ok', text: '## CHATROOM INTEGRATION\nNo tags.' })
    );

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text with one warning when the tag order is reversed', async () => {
    const text = await resolveInitSectionText(
      backendReturning({
        ...CONTRACT,
        status: 'ok',
        text: '</chatroom>\n## CHATROOM INTEGRATION\n<chatroom>',
      })
    );

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text with one warning for a second tag pair', async () => {
    const text = await resolveInitSectionText(
      backendReturning({
        ...CONTRACT,
        status: 'ok',
        text: `${BUNDLED}\n\n${BUNDLED}`,
      })
    );

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text and names the counts for an extra open tag', async () => {
    const text = await resolveInitSectionText(
      backendReturning({
        ...CONTRACT,
        status: 'ok',
        text: '<chatroom>\n## CHATROOM INTEGRATION\n<chatroom>\nDuplicate open.\n</chatroom>',
      })
    );

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
    expect(errorSpy.mock.calls.join(' ')).toContain('(found 2 and 1)');
  });

  it('returns the bundled text with one warning when the query rejects', async () => {
    const text = await resolveInitSectionText({
      fetchTemplate: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('returns the bundled text with one warning when the backend refuses the id', async () => {
    const text = await resolveInitSectionText(
      backendReturning({
        ...CONTRACT,
        status: 'invalid',
        code: 'UNKNOWN_TEMPLATE',
        message: 'The backend does not know this id.',
      })
    );

    expect(text).toBe(BUNDLED);
    expect(warningCount()).toBe(1);
  });

  it('makes no backend call when CHATROOM_TEMPLATE_SOURCE is bundled', async () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'bundled';
    const fetchTemplate = vi.fn(async (): Promise<CliTemplateResponse> => ({
      ...CONTRACT,
      status: 'none',
    }));

    const text = await resolveInitSectionText({ fetchTemplate });

    expect(text).toBe(BUNDLED);
    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(warningCount()).toBe(0);
  });
});

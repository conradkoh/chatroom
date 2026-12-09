/**
 * Convex template backend — unit tests.
 *
 * The module under test is the only place that knows the Convex function
 * reference. `getConvexClient` is mocked at the infrastructure boundary, so
 * the test observes the request the CLI sends and the response it returns.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createConvexTemplateBackend,
  getCliTemplateSource,
  warnBundledTemplateFallback,
} from './convex-template-backend.js';

const { getConvexClientMock, queryMock } = vi.hoisted(() => ({
  getConvexClientMock: vi.fn(),
  queryMock: vi.fn(),
}));

vi.mock('../convex/client.js', () => ({
  getConvexClient: getConvexClientMock,
}));

vi.mock('../../api.js', () => ({
  api: {
    prompts: {
      templates: {
        getCliTemplate: 'prompts/templates:getCliTemplate',
      },
    },
  },
}));

const RESPONSE = { contractVersion: 1, status: 'ok', text: 'backend text' } as const;

beforeEach(() => {
  getConvexClientMock.mockReset();
  queryMock.mockReset();
  getConvexClientMock.mockResolvedValue({ query: queryMock });
});

afterEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
  vi.restoreAllMocks();
});

describe('createConvexTemplateBackend', () => {
  it('calls api.prompts.templates.getCliTemplate with the request', async () => {
    queryMock.mockResolvedValue(RESPONSE);
    const request = { id: 'plan.view-template' as const };

    const result = await createConvexTemplateBackend().fetchTemplate(request);

    expect(result).toEqual(RESPONSE);
    expect(getConvexClientMock).toHaveBeenCalledTimes(1);
    expect(queryMock).toHaveBeenCalledWith('prompts/templates:getCliTemplate', request);
  });
});

describe('getCliTemplateSource', () => {
  it('defaults to the backend source', () => {
    delete process.env.CHATROOM_TEMPLATE_SOURCE;

    expect(getCliTemplateSource()).toBe('backend');
  });

  it('reads CHATROOM_TEMPLATE_SOURCE=bundled as the bundled source', () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'bundled';

    expect(getCliTemplateSource()).toBe('bundled');
  });

  it('treats any other value as the backend source', () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'something-else';

    expect(getCliTemplateSource()).toBe('backend');
  });
});

describe('warnBundledTemplateFallback', () => {
  it('prints one bounded stderr warning', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    warnBundledTemplateFallback(new Error(`first line\n${'x'.repeat(500)}`));

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const warning = errorSpy.mock.calls[0]?.[0] as string;
    expect(warning).toContain('Using the bundled template: first line');
    expect(warning).not.toContain('x'.repeat(10));
    expect(warning.length).toBeLessThan(300);
  });
});

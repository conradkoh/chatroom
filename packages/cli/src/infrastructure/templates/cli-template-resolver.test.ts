/**
 * resolveCliTemplate — unit tests.
 *
 * The fake backend is the substituted port. The tests cover every response
 * shape, every fallback trigger, and the kill switch. They never mock the
 * resolver itself.
 */

import type {
  CliTemplateRequest,
  CliTemplateResponse,
} from '@workspace/backend/prompts/cli/templates/contract.js';
import { describe, expect, it, vi } from 'vitest';

import type { ResolveCliTemplateOptions } from './cli-template-resolver.js';
import { CliTemplateInvalidError, resolveCliTemplate, type CliTemplateBackend } from './index.js';

const REQUEST: CliTemplateRequest = { id: 'grounding.view-template' };

function backendReturning(value: unknown): CliTemplateBackend {
  return { fetchTemplate: async () => value as CliTemplateResponse };
}

function options(overrides: Partial<ResolveCliTemplateOptions> = {}): ResolveCliTemplateOptions {
  return {
    backend: backendReturning({
      contractVersion: 1,
      status: 'ok',
      text: 'backend text',
    }),
    bundled: () => 'bundled text',
    ...overrides,
  };
}

describe('resolveCliTemplate', () => {
  it('returns the backend text and marks the backend source', async () => {
    const result = await resolveCliTemplate(REQUEST, options());

    expect(result).toEqual({ text: 'backend text', source: 'backend' });
  });

  it('returns null text for a none result', async () => {
    const result = await resolveCliTemplate(
      REQUEST,
      options({ backend: backendReturning({ contractVersion: 1, status: 'none' }) })
    );

    expect(result).toEqual({ text: null, source: 'backend' });
  });

  it('throws CliTemplateInvalidError for an invalid result and does not fall back', async () => {
    const bundled = vi.fn(() => 'bundled text');
    const onFallback = vi.fn();

    await expect(
      resolveCliTemplate(
        REQUEST,
        options({
          backend: backendReturning({
            contractVersion: 1,
            status: 'invalid',
            code: 'UNKNOWN_TEAM',
            message: 'Unknown team "tri".',
          }),
          bundled,
          onFallback,
        })
      )
    ).rejects.toMatchObject({
      name: 'CliTemplateInvalidError',
      code: 'UNKNOWN_TEAM',
      message: 'Unknown team "tri".',
    });

    expect(bundled).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('exposes the invalid error class with the code and message', async () => {
    await expect(
      resolveCliTemplate(
        REQUEST,
        options({
          backend: backendReturning({
            contractVersion: 1,
            status: 'invalid',
            code: 'MISSING_PAIR',
            message: 'A pair is required.',
          }),
        })
      )
    ).rejects.toBeInstanceOf(CliTemplateInvalidError);
  });

  it('falls back to the bundled text on a transport error and warns once', async () => {
    const reason = new Error('connect ECONNREFUSED');
    const onFallback = vi.fn();

    const result = await resolveCliTemplate(
      REQUEST,
      options({
        backend: {
          fetchTemplate: async () => {
            throw reason;
          },
        },
        onFallback,
      })
    );

    expect(result).toEqual({ text: 'bundled text', source: 'bundled' });
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith(reason);
  });

  it('falls back when the backend times out', async () => {
    const onFallback = vi.fn();

    const result = await resolveCliTemplate(
      REQUEST,
      options({
        backend: { fetchTemplate: () => new Promise<CliTemplateResponse>(() => {}) },
        timeoutMs: 10,
        onFallback,
      })
    );

    expect(result).toEqual({ text: 'bundled text', source: 'bundled' });
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect((onFallback.mock.calls[0]?.[0] as Error).message).toContain('timed out');
  });

  it('falls back when the backend returns a malformed response', async () => {
    const onFallback = vi.fn();

    const result = await resolveCliTemplate(
      REQUEST,
      options({ backend: backendReturning({ status: 'mystery' }), onFallback })
    );

    expect(result).toEqual({ text: 'bundled text', source: 'bundled' });
    expect((onFallback.mock.calls[0]?.[0] as Error).message).toContain('malformed');
  });

  it('does not call the backend when the source is bundled', async () => {
    const fetchTemplate = vi.fn(async () => ({ contractVersion: 1, status: 'none' }) as const);
    const bundled = vi.fn(() => 'bundled text');

    const result = await resolveCliTemplate(
      REQUEST,
      options({ backend: { fetchTemplate }, bundled, source: 'bundled' })
    );

    expect(result).toEqual({ text: 'bundled text', source: 'bundled' });
    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(bundled).toHaveBeenCalledTimes(1);
  });

  it('propagates a bundled renderer error', async () => {
    const renderError = new Error('Unknown team "tri".');

    await expect(
      resolveCliTemplate(
        REQUEST,
        options({
          backend: {
            fetchTemplate: async () => {
              throw new Error('offline');
            },
          },
          bundled: () => {
            throw renderError;
          },
        })
      )
    ).rejects.toBe(renderError);
  });
});

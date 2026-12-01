/**
 * Model refresh — server catalog fetch + overlay.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyCatalogOverlay, fetchHarnessCatalog } from './models-refresh.js';

const SESSION_ID = 'session-1';

/**
 * Client stub returning one canned result per call, in catalog order
 * (codex-sdk, claude-sdk). An Error entry rejects that call.
 */
function clientWith(sequence: (string[] | Error)[]) {
  const query = vi.fn();
  for (const result of sequence) {
    if (result instanceof Error) {
      query.mockRejectedValueOnce(result);
    } else {
      query.mockResolvedValueOnce(result);
    }
  }
  return { query };
}

describe('fetchHarnessCatalog', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    warnSpy?.mockRestore();
  });

  it('fetches one list per catalog-backed harness, concurrently', async () => {
    const client = clientWith([
      ['gpt-5.6-terra', 'gpt-5.6-terra[reasoning=high]'],
      ['claude-sonnet-4-6', 'claude-sonnet-4-6[effort=high]'],
    ]);

    const catalog = await fetchHarnessCatalog(client, SESSION_ID);

    expect(catalog).toEqual({
      'codex-sdk': ['gpt-5.6-terra', 'gpt-5.6-terra[reasoning=high]'],
      'claude-sdk': ['claude-sonnet-4-6', 'claude-sonnet-4-6[effort=high]'],
    });
    expect(client.query).toHaveBeenCalledTimes(2);
    for (const call of client.query.mock.calls) {
      expect(call[1]).toEqual({ sessionId: SESSION_ID });
    }
  });

  it('skips a harness whose query fails, keeping the others', async () => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = clientWith([['gpt-5.6-terra'], new Error('backend down')]);

    const catalog = await fetchHarnessCatalog(client, SESSION_ID);

    expect(catalog).toEqual({ 'codex-sdk': ['gpt-5.6-terra'] });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('claude-sdk'));
  });
});

describe('applyCatalogOverlay', () => {
  it.each([
    {
      name: 'nonempty discovery wins with no union against previous/fallback',
      discovered: { 'codex-sdk': ['openai/discovered'] },
      previous: { 'codex-sdk': ['openai/previous'] },
      catalog: { 'codex-sdk': ['openai/fallback'] },
      expected: ['openai/discovered'],
    },
    {
      name: 'empty discovery uses the previous successful snapshot',
      discovered: { 'codex-sdk': [] },
      previous: { 'codex-sdk': ['openai/previous'] },
      catalog: { 'codex-sdk': ['openai/fallback'] },
      expected: ['openai/previous'],
    },
    {
      name: 'empty discovery and empty previous use the frozen fallback',
      discovered: { 'codex-sdk': [] },
      previous: { 'codex-sdk': [] },
      catalog: { 'codex-sdk': ['openai/fallback'] },
      expected: ['openai/fallback'],
    },
    {
      name: 'empty discovery keeps discovery/previous when the catalog failed or is missing',
      discovered: { 'codex-sdk': ['openai/discovered'] },
      previous: { 'codex-sdk': ['openai/previous'] },
      catalog: {},
      expected: ['openai/discovered'],
    },
    {
      name: 'empty discovery with no previous keeps the missing catalog failure as empty',
      discovered: { 'codex-sdk': [] },
      previous: null,
      catalog: {},
      expected: [],
    },
    {
      name: 'all sources empty leaves an installed harness with an empty list',
      discovered: { 'codex-sdk': [] },
      previous: { 'codex-sdk': [] },
      catalog: { 'codex-sdk': [] },
      expected: [],
    },
  ])('selects Codex models: $name', ({ discovered, previous, catalog, expected }) => {
    applyCatalogOverlay(discovered, catalog, previous);
    expect(discovered['codex-sdk']).toEqual(expected);
  });

  it('does not resurrect an uninstalled Codex harness from previous or catalog', () => {
    const discovered: Record<string, string[]> = { 'claude-sdk': [] };
    applyCatalogOverlay(
      discovered,
      { 'codex-sdk': ['openai/fallback'], 'claude-sdk': ['anthropic/claude'] },
      { 'codex-sdk': ['openai/previous'] }
    );
    expect(discovered).not.toHaveProperty('codex-sdk');
    expect(discovered['claude-sdk']).toEqual(['anthropic/claude']);
  });

  it('keeps the Claude unconditional overlay and leaves other harnesses untouched', () => {
    const discovered: Record<string, string[]> = {
      'codex-sdk': ['openai/discovered'],
      'claude-sdk': ['anthropic/local'],
      'pi-sdk': ['local-model'],
    };

    applyCatalogOverlay(
      discovered,
      {
        'codex-sdk': ['openai/fallback'],
        // Claude replaces local discovery unconditionally, even when empty.
        'claude-sdk': [],
      },
      { 'codex-sdk': [] }
    );

    expect(discovered).toEqual({
      'codex-sdk': ['openai/discovered'],
      'claude-sdk': [],
      'pi-sdk': ['local-model'],
    });
  });

  it('returns the same map, copies selections and never mutates sources or previous', () => {
    const discovered: Record<string, string[]> = { 'codex-sdk': [] };
    const catalog = { 'codex-sdk': ['openai/fallback'], 'claude-sdk': ['anthropic/claude'] };
    const previous = { 'codex-sdk': ['openai/previous'] };
    const catalogCodex = [...catalog['codex-sdk']];
    const previousCodex = [...previous['codex-sdk']];

    const result = applyCatalogOverlay(discovered, catalog, previous);

    expect(result).toBe(discovered);
    // Empty discovery -> previous selection, copied (not the same array).
    expect(result['codex-sdk']).toEqual(['openai/previous']);
    expect(result['codex-sdk']).not.toBe(previous['codex-sdk']);
    expect(previous['codex-sdk']).toEqual(previousCodex);
    expect(catalog['codex-sdk']).toEqual(catalogCodex);
  });
});

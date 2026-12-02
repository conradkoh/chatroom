/**
 * Codex SDK model catalog adapter — unit tests.
 *
 * Exercises the real adapter through a fake `execFile` callback port only: no
 * real Codex binary, no network, no cache or auth file read.
 */

import { CODEX_MODEL_VARIANT_COMBINATIONS } from '@workspace/backend/src/domain/entities/harness/codex-sdk.model-variants.js';
import {
  decodeModelVariant,
  validateModelVariantParams,
} from '@workspace/backend/src/domain/entities/harness/model-variant.js';
import { describe, expect, it } from 'vitest';

import {
  readCodexSdkModelCatalog,
  type CodexCatalogExecError,
  type CodexCatalogExecFile,
} from './codex-sdk-model-catalog.js';

function fakeExecFile(outcome: string | CodexCatalogExecError) {
  const calls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const execFile: CodexCatalogExecFile = (file, args, options, callback) => {
    calls.push({ file, args, options });
    if (typeof outcome === 'string') callback(null, outcome, '');
    else callback(outcome, '', '');
  };
  return { execFile, calls };
}

const CATALOG_FIXTURE = {
  fetched_at: '2026-12-01T00:00:00Z',
  models: [
    {
      slug: 'gpt-6.2-sol',
      visibility: 'list',
      display_name: 'GPT-6.2 Sol',
      default_reasoning_level: 'medium',
      supported_reasoning_levels: [
        { effort: 'low', description: 'Fast' },
        { effort: 'medium', description: 'Balanced' },
        { effort: 'high', description: 'Deep' },
        { effort: 'ultra', description: 'Deepest' },
        { effort: 'turbo', description: 'An effort Chatroom does not know yet' },
      ],
    },
    { slug: 'gpt-6.2-astra', visibility: 'list' },
    {
      slug: 'gpt-future-orion',
      visibility: 'list',
      supported_reasoning_levels: [
        { effort: 'minimal' },
        { effort: 'persistent' },
        { effort: 'none' },
      ],
    },
    // Visible model whose source advertises no efforts at all.
    { slug: 'gpt-5.4-mini', visibility: 'list', supported_reasoning_levels: [] },
    // Never appear in the picker.
    { slug: 'gpt-reserve', visibility: 'hide', supported_reasoning_levels: [{ effort: 'high' }] },
    { slug: 'gpt-daybreak', visibility: 'internal' },
  ],
};

const EXPECTED = [
  'openai/gpt-6.2-sol',
  'openai/gpt-6.2-sol[reasoning=none]',
  'openai/gpt-6.2-sol[reasoning=low]',
  'openai/gpt-6.2-sol[reasoning=medium]',
  'openai/gpt-6.2-sol[reasoning=high]',
  'openai/gpt-6.2-sol[reasoning=ultra]',
  'openai/gpt-6.2-astra',
  'openai/gpt-6.2-astra[reasoning=none]',
  'openai/gpt-future-orion',
  'openai/gpt-future-orion[reasoning=none]',
  'openai/gpt-future-orion[reasoning=minimal]',
  'openai/gpt-future-orion[reasoning=persistent]',
  'openai/gpt-5.4-mini',
  'openai/gpt-5.4-mini[reasoning=none]',
];

const SECRET = 'sk-do-not-print-me';

describe('readCodexSdkModelCatalog', () => {
  it('runs the bundled Codex CLI and expands the visible catalog in order', async () => {
    const { execFile, calls } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    expect(models).toEqual(EXPECTED);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('/tmp/codex');
    expect(calls[0]?.args).toEqual(['debug', 'models']);
    expect(calls[0]?.options).toEqual({
      encoding: 'utf8',
      timeout: 30_000,
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    expect(calls[0]?.options).not.toHaveProperty('shell');
  });

  it('issues a fresh process read on every call (no memoization)', async () => {
    const { execFile, calls } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    await readCodexSdkModelCatalog('/tmp/codex', execFile);
    await readCodexSdkModelCatalog('/tmp/codex', execFile);

    expect(calls).toHaveLength(2);
  });

  it('emits only canonical variant strings the production schema accepts', async () => {
    const { execFile } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    for (const entry of models) {
      const decoded = decodeModelVariant(entry);
      expect(() =>
        validateModelVariantParams(decoded, CODEX_MODEL_VARIANT_COMBINATIONS)
      ).not.toThrow();
    }
  });

  it('prefixes the provider exactly once', async () => {
    const { execFile } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    for (const entry of models) {
      expect(entry.startsWith('openai/')).toBe(true);
      expect(entry.startsWith('openai/openai/')).toBe(false);
    }
  });

  it('omits unknown effort strings but still publishes the model', async () => {
    const { execFile } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    expect(models.some((entry) => entry.includes('turbo'))).toBe(false);
    expect(models).toEqual(
      expect.arrayContaining([
        'openai/gpt-6.2-sol',
        'openai/gpt-6.2-sol[reasoning=none]',
        'openai/gpt-6.2-sol[reasoning=low]',
        'openai/gpt-6.2-sol[reasoning=medium]',
        'openai/gpt-6.2-sol[reasoning=high]',
        'openai/gpt-6.2-sol[reasoning=ultra]',
      ])
    );
  });

  it('publishes plain + none for visible models with missing or empty efforts', async () => {
    const { execFile } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    const forSlug = (slug: string) => models.filter((entry) => entry.startsWith(`openai/${slug}`));
    expect(forSlug('gpt-6.2-astra')).toEqual([
      'openai/gpt-6.2-astra',
      'openai/gpt-6.2-astra[reasoning=none]',
    ]);
    expect(forSlug('gpt-5.4-mini')).toEqual([
      'openai/gpt-5.4-mini',
      'openai/gpt-5.4-mini[reasoning=none]',
    ]);
  });

  it('emits exactly one reasoning=none alias per visible slug', async () => {
    const { execFile } = fakeExecFile(JSON.stringify(CATALOG_FIXTURE));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    const aliases = models.filter((entry) => entry.endsWith('[reasoning=none]'));
    expect(aliases).toHaveLength(4);
    expect(new Set(aliases).size).toBe(4);
  });

  it('merges duplicate visible entries for the same slug without duplicate strings', async () => {
    const duplicateCatalog = {
      models: [
        {
          slug: 'gpt-6.2-sol',
          visibility: 'list',
          supported_reasoning_levels: [{ effort: 'low' }],
        },
        {
          slug: 'gpt-6.2-sol',
          visibility: 'list',
          supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }],
        },
      ],
    };
    const { execFile } = fakeExecFile(JSON.stringify(duplicateCatalog));

    const models = await readCodexSdkModelCatalog('/tmp/codex', execFile);

    expect(models).toEqual([
      'openai/gpt-6.2-sol',
      'openai/gpt-6.2-sol[reasoning=none]',
      'openai/gpt-6.2-sol[reasoning=low]',
      'openai/gpt-6.2-sol[reasoning=high]',
    ]);
  });

  describe('sanitized failures', () => {
    it('rejects a non-zero exit without leaking output', async () => {
      const error = Object.assign(new Error(`exit: ${SECRET}`), { code: 1 });
      const { execFile } = fakeExecFile(error);

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /^Codex model catalog command failed: error code 1$/
      );
    });

    it('rejects a spawn failure', async () => {
      const { execFile } = fakeExecFile({ code: 'ENOENT' } as CodexCatalogExecError);

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /error code ENOENT/
      );
    });

    it('rejects a timeout or kill signal', async () => {
      const { execFile } = fakeExecFile({
        killed: true,
        signal: 'SIGKILL',
      } as CodexCatalogExecError);

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /terminated by SIGKILL/
      );
    });

    it('rejects an output buffer overflow', async () => {
      const { execFile } = fakeExecFile({
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      } as CodexCatalogExecError);

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /output exceeded the maximum buffer size/
      );
    });

    it('rejects non-JSON output without leaking it', async () => {
      const { execFile } = fakeExecFile(SECRET);

      const error = await readCodexSdkModelCatalog('/tmp/codex', execFile).catch(
        (err: unknown) => err
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Codex model catalog is invalid: output is not JSON');
      expect((error as Error).message).not.toContain(SECRET);
    });

    it('rejects an envelope without a models array', async () => {
      const { execFile } = fakeExecFile(JSON.stringify({ models: 'nope' }));

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /missing models array/
      );
    });

    it.each(['gpt 6.2 sol', 'gpt[x=y]', ''])(
      'rejects a visible entry with malformed slug %j',
      async (slug) => {
        const { execFile } = fakeExecFile(
          JSON.stringify({ models: [{ slug, visibility: 'list' }] })
        );

        await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
          /slug is not a plain model id/
        );
      }
    );

    it('rejects non-array supported_reasoning_levels', async () => {
      const { execFile } = fakeExecFile(
        JSON.stringify({
          models: [{ slug: 'gpt-6.2-sol', visibility: 'list', supported_reasoning_levels: 'high' }],
        })
      );

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /is not an array/
      );
    });

    it('rejects an effort entry without an effort', async () => {
      const { execFile } = fakeExecFile(
        JSON.stringify({
          models: [
            {
              slug: 'gpt-6.2-sol',
              visibility: 'list',
              supported_reasoning_levels: [{ description: 'x' }],
            },
          ],
        })
      );

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /entry has no effort/
      );
    });

    it.each([
      ['an empty catalog', { models: [] }],
      ['a hidden-only catalog', { models: [{ slug: 'gpt-reserve', visibility: 'hide' }] }],
    ])('rejects %s as no visible models', async (_label, payload) => {
      const { execFile } = fakeExecFile(JSON.stringify(payload));

      await expect(readCodexSdkModelCatalog('/tmp/codex', execFile)).rejects.toThrow(
        /Codex model catalog returned no visible models/
      );
    });
  });
});

/**
 * Model variant encoding + server model catalog — unit tests.
 */

import { describe, expect, test } from 'vitest';

import { CLAUDE_MODEL_VARIANT_COMBINATIONS } from './claude.model-variants';
import { CODEX_MODEL_VARIANT_COMBINATIONS } from './codex-sdk.model-variants';
import {
  cursorLegacySlugToVariant,
  normalizeCursorParamsForCliSlug,
} from './cursor.model-variants';
import { HARNESS_MODEL_CATALOG, type CatalogBackedHarness } from './model-catalog';
import {
  ModelVariantParseError,
  ModelVariantValidationError,
  PLAIN_MODEL_SCHEMA,
  decodeModelVariant,
  encodeModelVariant,
  expandModelVariantCatalog,
  formatModelVariantParamsSuffix,
  validateModelVariantParams,
} from './model-variant';

describe('decodeModelVariant', () => {
  test('plain model id decodes to empty params', () => {
    expect(decodeModelVariant('gpt-5.6-sol')).toEqual({ model: 'gpt-5.6-sol', params: {} });
  });

  test('single param variant decodes', () => {
    expect(decodeModelVariant('gpt-5.6-sol[reasoning=high]')).toEqual({
      model: 'gpt-5.6-sol',
      params: { reasoning: 'high' },
    });
  });

  test('multi-param variant decodes in order', () => {
    expect(decodeModelVariant('gpt-5.6-sol[reasoning=high,param2=<value2>]')).toEqual({
      model: 'gpt-5.6-sol',
      params: { reasoning: 'high', param2: '<value2>' },
    });
  });

  test('hyphenated keys and placeholder values decode', () => {
    expect(decodeModelVariant('m[web-search=true]')).toEqual({
      model: 'm',
      params: { 'web-search': 'true' },
    });
  });

  test.each([
    '',
    '[reasoning=high]',
    'gpt[ ]',
    'gpt[]',
    'gpt[reasoning]',
    'gpt[=high]',
    'gpt[reasoning=]',
    'gpt[reasoning=high,]',
    'gpt[reasoning=high,reasoning=low]',
    'gpt[reasoning=high]extra',
    'gpt[reasoning=high][more=x]',
    'gpt[a b=c]',
    'gpt[reasoning=high,param2=with=equals]',
    'gpt[reasoning=high,param2=with,comma]',
    'gpt[reasoning=high,param2=with]bracket]',
  ])('rejects malformed %j', (input) => {
    expect(() => decodeModelVariant(input)).toThrow(ModelVariantParseError);
  });
});

describe('encodeModelVariant', () => {
  test('inverse of decode for plain and variant forms', () => {
    expect(encodeModelVariant('gpt-5.6-sol')).toBe('gpt-5.6-sol');
    expect(encodeModelVariant('gpt-5.6-sol', { reasoning: 'high' })).toBe(
      'gpt-5.6-sol[reasoning=high]'
    );
    expect(encodeModelVariant('gpt-5.6-sol', { reasoning: 'high', param2: '<value2>' })).toBe(
      'gpt-5.6-sol[reasoning=high,param2=<value2>]'
    );
  });

  test('round-trips through decode', () => {
    const encoded = 'gpt-5.6-sol[reasoning=high,param2=<value2>]';
    const { model, params } = decodeModelVariant(encoded);
    expect(encodeModelVariant(model, params)).toBe(encoded);
  });
});

describe('validateModelVariantParams', () => {
  test('accepts every codex allowed combination', () => {
    // Plain id (no params) is itself an allowed combination.
    expect(
      validateModelVariantParams(
        decodeModelVariant('gpt-5.6-sol'),
        CODEX_MODEL_VARIANT_COMBINATIONS
      ).params
    ).toEqual({});
    for (const level of ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
      const variant = validateModelVariantParams(
        decodeModelVariant(`gpt-5.6-sol[reasoning=${level}]`),
        CODEX_MODEL_VARIANT_COMBINATIONS
      );
      expect(variant.params.reasoning).toBe(level);
    }
  });

  test('rejects params from another harness vocabulary', () => {
    expect(() =>
      validateModelVariantParams(
        decodeModelVariant('gpt-5.6-sol[thinking=high]'),
        CODEX_MODEL_VARIANT_COMBINATIONS
      )
    ).toThrow(ModelVariantValidationError);
  });

  test('rejects disallowed values', () => {
    expect(() =>
      validateModelVariantParams(
        decodeModelVariant('gpt-5.6-sol[reasoning=ultra]'),
        CODEX_MODEL_VARIANT_COMBINATIONS
      )
    ).toThrow(ModelVariantValidationError);
  });

  test('rejects unsupported combinations (extra param alongside a supported one)', () => {
    expect(() =>
      validateModelVariantParams(
        decodeModelVariant('gpt-5.6-sol[reasoning=high,param2=<value2>]'),
        CODEX_MODEL_VARIANT_COMBINATIONS
      )
    ).toThrow(ModelVariantValidationError);
  });

  test('plain ids only for harnesses without variant params', () => {
    expect(validateModelVariantParams(decodeModelVariant('auto'), PLAIN_MODEL_SCHEMA)).toEqual({
      model: 'auto',
      params: {},
    });
    expect(() =>
      validateModelVariantParams(decodeModelVariant('auto[composer=2.5]'), PLAIN_MODEL_SCHEMA)
    ).toThrow(ModelVariantValidationError);
  });
});

describe('HARNESS_MODEL_CATALOG', () => {
  const HARNESS_SCHEMAS: Record<CatalogBackedHarness, typeof PLAIN_MODEL_SCHEMA> = {
    'codex-sdk': CODEX_MODEL_VARIANT_COMBINATIONS,
    'claude-sdk': CLAUDE_MODEL_VARIANT_COMBINATIONS,
  };

  test('every catalog entry decodes and validates against its harness schema', () => {
    for (const harness of Object.keys(HARNESS_MODEL_CATALOG) as CatalogBackedHarness[]) {
      for (const entry of HARNESS_MODEL_CATALOG[harness]) {
        // Strict parse + combination check: a catalog typo fails here instead
        // of at daemon spawn.
        const decoded = decodeModelVariant(entry);
        expect(() => validateModelVariantParams(decoded, HARNESS_SCHEMAS[harness])).not.toThrow();
      }
    }
  });

  test('Codex compatibility fallback keeps the legacy plain ids and reasoning levels', () => {
    const codex = HARNESS_MODEL_CATALOG['codex-sdk'];
    const expectedCodexBaseIds = [
      'gpt-6-astra',
      'gpt-6.1-sol',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-5.6-sol',
      'gpt-5.5',
      'gpt-5.4-mini',
    ] as const;
    const modelsWithoutNone = ['gpt-6-astra', 'gpt-6.1-sol'] as const;
    const levelsWithoutNone = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
    const levelsWithNone = ['none', ...levelsWithoutNone] as const;
    const entriesFor = (base: string, levels: readonly string[]) => [
      `openai/${base}`,
      ...levels.map((level) => `openai/${base}[reasoning=${level}]`),
    ];

    const expectedCodexEntries = expectedCodexBaseIds.flatMap((base) =>
      entriesFor(
        base,
        modelsWithoutNone.some((model) => model === base) ? levelsWithoutNone : levelsWithNone
      )
    );
    expect(codex).toEqual(expectedCodexEntries);

    for (const base of modelsWithoutNone) {
      expect(codex.filter((entry) => entry.startsWith(`openai/${base}`))).toEqual(
        entriesFor(base, levelsWithoutNone)
      );
      expect(codex).not.toContain(`openai/${base}[reasoning=none]`);
    }
  });

  test('accepts a future Codex id and saved plain/none/max variants without an allowlist', () => {
    for (const entry of [
      'openai/future-codex',
      'openai/future-codex[reasoning=none]',
      'openai/future-codex[reasoning=max]',
    ]) {
      expect(() =>
        validateModelVariantParams(decodeModelVariant(entry), CODEX_MODEL_VARIANT_COMBINATIONS)
      ).not.toThrow();
    }
    for (const level of ['ultra', 'minimal', 'persistent'] as const) {
      expect(() =>
        validateModelVariantParams(
          decodeModelVariant(`openai/future-codex[reasoning=${level}]`),
          CODEX_MODEL_VARIANT_COMBINATIONS
        )
      ).toThrow(ModelVariantValidationError);
    }
  });

  test('cursorLegacySlugToVariant parses CLI slugs', () => {
    expect(cursorLegacySlugToVariant('gpt-5.4-high')).toEqual({
      base: 'gpt-5.4',
      params: { effort: 'high' },
    });
    expect(cursorLegacySlugToVariant('claude-4.6-opus-max-thinking')).toEqual({
      base: 'claude-4.6-opus',
      params: { effort: 'xhigh', thinking: 'enabled' },
    });
    expect(cursorLegacySlugToVariant('gpt-5.6-luna-max')).toEqual({
      base: 'gpt-5.6-luna',
      params: { effort: 'max' },
    });
    expect(cursorLegacySlugToVariant('composer-2.5')).toBeUndefined();
  });

  test('normalizeCursorParamsForCliSlug maps reasoning to effort', () => {
    expect(normalizeCursorParamsForCliSlug({ reasoning: 'max' })).toEqual({ effort: 'max' });
    expect(normalizeCursorParamsForCliSlug({ reasoning: 'none' })).toEqual({});
    expect(normalizeCursorParamsForCliSlug({ effort: 'high', reasoning: 'max' })).toEqual({
      effort: 'high',
    });
    expect(normalizeCursorParamsForCliSlug({ reasoning: 'high', fast: 'false' })).toEqual({
      effort: 'high',
    });
    expect(normalizeCursorParamsForCliSlug({ reasoning: 'high', fast: 'true' })).toEqual({
      effort: 'high',
      fast: 'enabled',
    });
  });

  test('formats suffixes and expands catalogs', () => {
    expect(formatModelVariantParamsSuffix({ effort: 'none' })).toBe('[effort=none]');
    expect(formatModelVariantParamsSuffix({})).toBe('');
    expect(expandModelVariantCatalog(['model'], [{}, { effort: 'none' }])).toEqual([
      'model',
      'model[effort=none]',
    ]);
  });

  test('claude catalog lists all base ids including unversioned aliases', () => {
    const expectedClaudeBaseIds = [
      'opus',
      'sonnet',
      'haiku',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-fable-5-2',
      'claude-fable-5-1',
      'claude-fable-5',
      'claude-mythos-5-1',
      'claude-mythos-5',
      'claude-opus-5-5',
      'claude-opus-4-8',
      'claude-opus-4-7',
      'claude-opus-4-6',
      'claude-opus-4-5-20251101',
      'claude-sonnet-5-5',
      'claude-sonnet-4-6',
      'claude-sonnet-4-5-20250929',
      'claude-haiku-5-5',
      'claude-haiku-4-5',
      'claude-haiku-4-5-20251001',
    ] as const;
    for (const harness of ['claude-sdk'] as const) {
      const catalog = HARNESS_MODEL_CATALOG[harness];
      const baseIds = catalog.map((entry) => decodeModelVariant(entry).model);
      // All catalog aliases and provider-documented exact ids are independently specified above.
      expect(new Set(baseIds).size).toBe(expectedClaudeBaseIds.length);
      for (const base of expectedClaudeBaseIds) {
        expect(baseIds).toContain(`anthropic/${base}`);
      }
      // Unversioned aliases are present (resolved by claude CLI at spawn time).
      expect(baseIds).toContain('anthropic/opus');
      expect(baseIds).toContain('anthropic/sonnet');
      expect(baseIds).toContain('anthropic/haiku');
      // Versioned ids are present.
      expect(baseIds).toContain('anthropic/claude-opus-5');
      expect(baseIds).toContain('anthropic/claude-sonnet-5');
      expect(baseIds).toContain('anthropic/claude-fable-5-2');
      expect(baseIds).toContain('anthropic/claude-sonnet-4-6');
      expect(baseIds).toContain('anthropic/claude-haiku-4-5');
      for (const model of [
        'claude-haiku-5-5',
        'claude-sonnet-5-5',
        'claude-mythos-5-1',
        'claude-mythos-5',
      ] as const) {
        expect(catalog).toContain(`anthropic/${model}`);
        for (const effort of ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
          expect(catalog).toContain(`anthropic/${model}[effort=${effort}]`);
        }
      }
    }
  });
});

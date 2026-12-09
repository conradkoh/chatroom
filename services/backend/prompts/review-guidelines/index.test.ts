/**
 * composeGuidelines — unit tests.
 *
 * The composer is the one source for reference-document text. The public query
 * and the CLI fallback both call it, so these tests pin the title, the content,
 * and the section order for each type, plus the display data that
 * `chatroom guidelines list` prints.
 */

import { describe, expect, test } from 'vitest';

import {
  composeGuidelines,
  GUIDELINE_TYPE_DESCRIPTIONS,
  GUIDELINE_TYPES,
  type GuidelineType,
} from './index';

const TITLES: Record<GuidelineType, string> = {
  coding: 'Coding Review Guidelines',
  security: 'Security Review Guidelines',
  design: 'Design Review Guidelines',
  performance: 'Performance Review Guidelines',
  all: 'All Review Guidelines',
};

describe('composeGuidelines', () => {
  test('returns the title and non-empty content for each type', () => {
    for (const type of GUIDELINE_TYPES) {
      const result = composeGuidelines(type);

      expect(result.type, type).toBe(type);
      expect(result.title, type).toBe(TITLES[type]);
      expect(result.content.trim().length, type).toBeGreaterThan(0);
    }
  });

  test('joins the four sections in order for all', () => {
    const { content } = composeGuidelines('all');
    const headings = [
      '# Coding Review Guidelines',
      '# Security Review Guidelines',
      '# Design Review Guidelines',
      '# Performance Review Guidelines',
    ].map((heading) => content.indexOf(heading));

    for (const index of headings) expect(index).toBeGreaterThan(-1);
    expect(headings).toEqual([...headings].sort((a, b) => a - b));
  });

  test('includes the coding text unchanged inside all', () => {
    const coding = composeGuidelines('coding').content;

    expect(composeGuidelines('all').content).toContain(coding);
  });
});

describe('GUIDELINE_TYPE_DESCRIPTIONS', () => {
  test('describes every guideline type once, in declaration order', () => {
    expect(GUIDELINE_TYPE_DESCRIPTIONS.map((entry) => entry.type)).toEqual([...GUIDELINE_TYPES]);
  });
});

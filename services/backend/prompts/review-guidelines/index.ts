/**
 * Guidelines module exports
 *
 * `composeGuidelines` is the one composition for reference-document text.
 * The public Convex query and the CLI fallback both call it.
 */

import { getReviewGuidelines } from './review';
import { getDesignPolicy } from '../policies/design';
import { getPerformancePolicy } from '../policies/performance';
import { getSecurityPolicy } from '../policies/security';

export { REVIEW_PRINCIPLES, REVIEW_PROCESS, GUIDELINE_FILE_LOCATIONS } from './review';

/** Reference-document kinds the CLI and the query accept. */
export const GUIDELINE_TYPES = ['coding', 'security', 'design', 'performance', 'all'] as const;

export type GuidelineType = (typeof GUIDELINE_TYPES)[number];

/** Display data for `chatroom guidelines list`; the query and the CLI fallback share it. */
export const GUIDELINE_TYPE_DESCRIPTIONS: readonly {
  type: GuidelineType;
  description: string;
}[] = [
  { type: 'coding', description: 'Code review guidelines (TypeScript, patterns, quality)' },
  { type: 'security', description: 'Security review guidelines (auth, input, data handling)' },
  { type: 'design', description: 'Design review guidelines (UI/UX, design system, a11y)' },
  {
    type: 'performance',
    description: 'Performance review guidelines (frontend, backend, optimization)',
  },
  { type: 'all', description: 'All guidelines combined' },
];

export interface ComposedGuidelines {
  type: GuidelineType;
  title: string;
  content: string;
}

function codingGuidelines(): ComposedGuidelines {
  return {
    type: 'coding',
    title: 'Coding Review Guidelines',
    content: getReviewGuidelines(),
  };
}

function securityGuidelines(): ComposedGuidelines {
  return {
    type: 'security',
    title: 'Security Review Guidelines',
    content: getSecurityPolicy(),
  };
}

function designGuidelines(): ComposedGuidelines {
  return {
    type: 'design',
    title: 'Design Review Guidelines',
    content: getDesignPolicy(),
  };
}

function performanceGuidelines(): ComposedGuidelines {
  return {
    type: 'performance',
    title: 'Performance Review Guidelines',
    content: getPerformancePolicy(),
  };
}

function allGuidelines(): ComposedGuidelines {
  return {
    type: 'all',
    title: 'All Review Guidelines',
    content: [
      '# Coding Review Guidelines\n',
      getReviewGuidelines(),
      '\n\n# Security Review Guidelines\n',
      getSecurityPolicy(),
      '\n\n# Design Review Guidelines\n',
      getDesignPolicy(),
      '\n\n# Performance Review Guidelines\n',
      getPerformancePolicy(),
    ].join(''),
  };
}

/** One composer per type. The record makes a missing type a compile error. */
const GUIDELINE_COMPOSERS: Record<GuidelineType, () => ComposedGuidelines> = {
  coding: codingGuidelines,
  security: securityGuidelines,
  design: designGuidelines,
  performance: performanceGuidelines,
  all: allGuidelines,
};

/** Compose the reference-document text for one kind. Pure: no console, no DB, no env. */
export function composeGuidelines(type: GuidelineType): ComposedGuidelines {
  return GUIDELINE_COMPOSERS[type]();
}

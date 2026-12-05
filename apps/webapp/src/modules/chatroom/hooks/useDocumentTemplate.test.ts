import { renderHook } from '@testing-library/react';
import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template';
import { DOCUMENT_READ_KINDS } from '@workspace/backend/src/domain/entities/document';
import { describe, expect, it } from 'vitest';

import { useDocumentTemplate } from './useDocumentTemplate';

const EXPECTED_SHAPE: Record<string, 'skeleton' | 'guidance'> = {
  prd: 'skeleton',
  'coding-standards-audit': 'skeleton',
  plan: 'skeleton',
  grounding: 'skeleton',
  design: 'guidance',
  'ux-design': 'guidance',
  research: 'guidance',
  review: 'guidance',
  note: 'guidance',
};

describe('useDocumentTemplate', () => {
  it('returns ready on the first render for all nine readable kinds', () => {
    for (const kind of DOCUMENT_READ_KINDS) {
      const { result } = renderHook(() => useDocumentTemplate(kind));

      expect(result.current.state.status, kind).toBe('ready');
      const state = result.current.state;
      if (state.status !== 'ready') throw new Error(`expected ready for ${kind}`);
      expect(state.kind, kind).toBe(kind);
      expect(state.text, kind).toBe(viewDocumentTemplate(kind)?.text);
      expect(state.shape, kind).toBe(EXPECTED_SHAPE[kind]);
    }
  });

  it('never enters loading', () => {
    const { result } = renderHook(() => useDocumentTemplate('design'));

    expect(result.current.state.status).not.toBe('loading');
  });

  it('the empty kind is unsupported and does not render a template', () => {
    const { result } = renderHook(() => useDocumentTemplate(''));

    expect(result.current.state).toEqual({ status: 'unsupported', kind: '' });
    expect('text' in result.current.state).toBe(false);
  });

  it('an unknown kind is unsupported', () => {
    const { result } = renderHook(() => useDocumentTemplate('widget'));

    expect(result.current.state).toEqual({ status: 'unsupported', kind: 'widget' });
  });

  it('changing the kind replaces the template without stale text', () => {
    const { result, rerender } = renderHook(
      ({ kind }: { kind: string }) => useDocumentTemplate(kind),
      {
        initialProps: { kind: 'prd' },
      }
    );

    const text = () => {
      const state = result.current.state;
      return state.status === 'ready' ? state.text : '';
    };
    const kind = () => {
      const state = result.current.state;
      return 'kind' in state ? state.kind : undefined;
    };

    expect(kind()).toBe('prd');
    expect(text()).toContain('# PRD: <title>');
    expect(text()).not.toContain('## Phases');
    expect(text()).not.toContain('Document kind: note');

    rerender({ kind: 'plan' });
    expect(kind()).toBe('plan');
    expect(text()).toContain('## Phases');
    expect(text()).not.toContain('# PRD: <title>');
    expect(text()).not.toContain('Document kind: note');

    rerender({ kind: 'widget' });
    expect(result.current.state.status).toBe('unsupported');
    expect(text()).toBe('');

    rerender({ kind: 'note' });
    expect(kind()).toBe('note');
    expect(text()).toContain('Document kind: note');
    expect(text()).not.toContain('# PRD: <title>');
    expect(text()).not.toContain('## Phases');
  });

  it('retry leaves a supported result unchanged and is stable', () => {
    const { result, rerender } = renderHook(() => useDocumentTemplate('prd'));

    const before = result.current.state;
    const retry = result.current.retry;
    retry();
    expect(result.current.state).toEqual(before);

    rerender();
    expect(result.current.retry).toBe(retry);
    expect(result.current.state).toEqual(before);
  });

  it('retry on an unsupported result does not change the state', () => {
    const { result } = renderHook(() => useDocumentTemplate('widget'));
    const before = result.current.state;

    result.current.retry();

    expect(result.current.state).toEqual(before);
  });

  it('rerendering the same kind keeps the same text', () => {
    const { result, rerender } = renderHook(() => useDocumentTemplate('design'));
    const first = result.current.state;
    if (first.status !== 'ready') throw new Error('expected ready');

    rerender();

    const second = result.current.state;
    if (second.status !== 'ready') throw new Error('expected ready');
    expect(second.text).toBe(first.text);
    expect(second.text).toBe(viewDocumentTemplate('design')?.text);
  });
});

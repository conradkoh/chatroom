'use client';

import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template';
import { useMemo } from 'react';

import type { DocumentTemplateState } from '../components/documents/documentPresentation';

/** A synchronous canonical source has nothing to re-attempt. Stable identity on purpose. */
function noop(): void {
  /* No async read in this adapter. */
}

/**
 * Canonical template text for a kind resolved by `documents.get`.
 *
 * Synchronous by design: the template ships with the app version, so the UI never shows
 * an artificial loading step. `''` is the unresolved kind — answer `unsupported` without
 * touching the renderer and never `note` (legacy defaulting belongs to `readDocument`).
 * A renderer exception becomes `error` here so it never reaches the document boundary.
 */
export function useDocumentTemplate(kind: string): {
  state: DocumentTemplateState;
  retry: () => void;
} {
  const state = useMemo<DocumentTemplateState>(() => {
    if (kind === '') return { status: 'unsupported', kind };
    try {
      const template = viewDocumentTemplate(kind);
      return template === null ? { status: 'unsupported', kind } : { status: 'ready', ...template };
    } catch {
      return { status: 'error', kind };
    }
  }, [kind]);

  return { state, retry: noop };
}

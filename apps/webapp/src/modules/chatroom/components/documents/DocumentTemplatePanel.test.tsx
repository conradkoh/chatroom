import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template';
import { describe, expect, it, vi } from 'vitest';

import type { DocumentTemplateState } from './documentPresentation';
import { DocumentTemplatePanel } from './DocumentTemplatePanel';

const onRetry = vi.fn();
const onShowDocument = vi.fn();

const renderPanel = (state: DocumentTemplateState, kind = 'prd') =>
  render(
    <DocumentTemplatePanel
      kind={kind}
      state={state}
      onRetry={onRetry}
      onShowDocument={onShowDocument}
    />
  );

describe('DocumentTemplatePanel', () => {
  it('renders the prd skeleton with provenance and no guidance sentence', () => {
    renderPanel({
      status: 'ready',
      kind: 'prd',
      shape: 'skeleton',
      text: viewDocumentTemplate('prd')!.text,
    });

    expect(screen.getByText('Template · PRD')).toBeInTheDocument();
    const provenance = screen.getByTestId('document-template-provenance');
    expect(provenance).toHaveTextContent('current prd template');
    expect(provenance).toHaveTextContent('was not recorded');
    expect(provenance).not.toHaveTextContent('has no prescribed body skeleton');

    const markdown = screen.getByTestId('document-template-markdown');
    expect(markdown).toHaveTextContent('PRD: <title>');
    for (const heading of [
      'Summary',
      'Problem statement',
      'Requirements',
      'In scope',
      'Out of scope',
      'Consistency with existing functionality',
      'UI and UX review',
      'Product decisions made',
      'Open questions for the user',
    ]) {
      expect(markdown).toHaveTextContent(heading);
    }
  });

  it('renders guidance kinds with the authoring contract and no alert', () => {
    renderPanel(
      {
        status: 'ready',
        kind: 'note',
        shape: 'guidance',
        text: viewDocumentTemplate('note')!.text,
      },
      'note'
    );

    const markdown = screen.getByTestId('document-template-markdown');
    expect(markdown).toHaveTextContent('Document kind: note');
    expect(markdown).toHaveTextContent('Owner roles: any agent role');
    expect(markdown).toHaveTextContent('Publish:');
    expect(markdown).toHaveTextContent('Revise:');
    expect(markdown).toHaveTextContent('Read:');
    expect(screen.getByTestId('document-template-provenance')).toHaveTextContent(
      'has no prescribed body skeleton'
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('document-template-retry')).toBeNull();
  });

  it('treats blank ready text as unavailable, not as an empty template', () => {
    renderPanel({ status: 'ready', kind: 'prd', shape: 'skeleton', text: '   ' });

    expect(screen.getByText('Template unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('document-template-markdown')).toBeNull();
    expect(screen.getByTestId('document-template-retry')).toBeInTheDocument();
    expect(screen.getByTestId('document-template-show-document')).toBeInTheDocument();
  });

  it('explains an unsupported kind with only the show-document action', () => {
    renderPanel({ status: 'unsupported', kind: 'widget' }, 'widget');

    expect(screen.getByText('No template for this kind')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('widget');
    expect(screen.queryByTestId('document-template-retry')).toBeNull();
    expect(screen.getAllByText('Read the document')).toHaveLength(1);
  });

  it('renders an error with retry and show-document actions', async () => {
    onRetry.mockClear();
    onShowDocument.mockClear();
    renderPanel({ status: 'error', kind: 'prd' });

    expect(screen.getByRole('alert')).toHaveTextContent('Template could not be loaded');

    await userEvent.click(screen.getByTestId('document-template-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByText('Read the document'));
    expect(onShowDocument).toHaveBeenCalledTimes(1);
  });

  it('shows the loading skeleton without markdown', () => {
    renderPanel({ status: 'loading' });

    expect(screen.getByRole('status', { name: 'Loading template' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.queryByTestId('document-template-markdown')).toBeNull();
  });

  it('renders every state inside the named region', () => {
    const states: DocumentTemplateState[] = [
      { status: 'loading' },
      { status: 'ready', kind: 'prd', shape: 'skeleton', text: viewDocumentTemplate('prd')!.text },
      { status: 'ready', kind: 'prd', shape: 'skeleton', text: '   ' },
      { status: 'unsupported', kind: 'widget' },
      { status: 'error', kind: 'prd' },
    ];

    for (const state of states) {
      const { unmount } = renderPanel(state);

      const region = screen.getByTestId('document-template-panel');
      expect(region).toHaveAttribute('role', 'region');
      expect(region).toHaveAttribute('aria-label', 'Document template');
      unmount();
    }
  });

  it('renders plan and grounding literally with no copy or diagram control', () => {
    for (const kind of ['plan', 'grounding'] as const) {
      const template = viewDocumentTemplate(kind)!;
      const { unmount } = renderPanel(
        { status: 'ready', kind, shape: 'skeleton', text: template.text },
        kind
      );

      const markdown = screen.getByTestId('document-template-markdown');
      if (kind === 'plan') {
        expect(markdown).toHaveTextContent('<plan title>');
        expect(markdown).toHaveTextContent('Phases');
      } else {
        expect(markdown).toHaveTextContent('<A>->><B>');
        expect(markdown).toHaveTextContent('Rules for this document:');
      }
      expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
      expect(screen.queryByTestId('mermaid-inline-scroll')).toBeNull();
      unmount();
    }
  });
});

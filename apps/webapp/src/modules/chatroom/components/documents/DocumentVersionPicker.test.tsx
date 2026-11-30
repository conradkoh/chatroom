import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { DocumentVersionEntry } from './documentPresentation';
import { DocumentVersionPicker } from './DocumentVersionPicker';

const CHAIN: DocumentVersionEntry[] = [
  {
    _id: 'a3',
    version: 3,
    createdAt: 3,
    mimeType: 'text/markdown',
    content: '# Release notes v3',
    isLatest: true,
  },
  {
    _id: 'a2',
    version: 2,
    createdAt: 2,
    mimeType: 'text/markdown',
    content: '# Release notes v2',
    isLatest: false,
  },
  {
    _id: 'a1',
    version: 1,
    createdAt: 1,
    mimeType: 'text/markdown',
    content: '# Release notes v1',
    isLatest: false,
  },
];

describe('DocumentVersionPicker', () => {
  it('shows a skeleton while the chain is loading', () => {
    render(
      <DocumentVersionPicker versions={undefined} displayVersion={1} onSelect={() => undefined} />
    );

    expect(screen.queryByTestId('document-version-trigger')).not.toBeInTheDocument();
    expect(screen.queryByTestId('document-version-static')).not.toBeInTheDocument();
  });

  it('shows a static chip for a single version', () => {
    render(
      <DocumentVersionPicker versions={[CHAIN[2]!]} displayVersion={1} onSelect={() => undefined} />
    );

    expect(screen.getByTestId('document-version-static')).toHaveTextContent('v1 (latest)');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('renders a combobox for a real chain with the current version label', () => {
    render(
      <DocumentVersionPicker versions={CHAIN} displayVersion={3} onSelect={() => undefined} />
    );

    const combobox = screen.getByRole('combobox');
    expect(combobox).toHaveAccessibleName('Document version');
    expect(combobox).toHaveTextContent('v3 (latest)');
    expect(screen.queryByTestId('document-version-static')).not.toBeInTheDocument();
  });

  it('disables the control when asked', () => {
    render(
      <DocumentVersionPicker
        versions={CHAIN}
        displayVersion={3}
        onSelect={() => undefined}
        disabled
      />
    );

    expect(screen.getByRole('combobox')).toBeDisabled();
  });
});

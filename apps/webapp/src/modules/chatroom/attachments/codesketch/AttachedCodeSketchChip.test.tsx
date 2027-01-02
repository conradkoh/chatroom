import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachedCodeSketchChip } from './AttachedCodeSketchChip';

const mocks = vi.hoisted(() => ({
  draft: undefined as
    | {
        _id: string;
        name: string;
        entries: { kind: 'file'; path: string; content: string }[];
        fileCount: number;
        contentChars: number;
        updatedAt: number;
      }
    | undefined,
  queryError: false,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    codesketches: { getDraft: 'codesketches:getDraft', createDraft: 'codesketches:createDraft' },
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => {
    if (mocks.queryError) throw new Error('draft gone');
    return mocks.draft;
  },
  useSessionMutation: () => vi.fn().mockResolvedValue({ draftId: 'copy-1' }),
}));

function renderChip() {
  return render(
    <AttachedCodeSketchChip
      mode="editable"
      draftId={'d1' as Id<'chatroom_codesketchDrafts'>}
      name="Auth redesign"
      fileCount={1}
      contentChars={27}
      onRemove={vi.fn()}
    />
  );
}

describe('AttachedCodeSketchChip editable preview', () => {
  beforeEach(() => {
    mocks.draft = undefined;
    mocks.queryError = false;
  });

  it('loads draft files when the preview opens', async () => {
    mocks.draft = {
      _id: 'd1',
      name: 'Auth redesign',
      entries: [{ kind: 'file', path: 'src/auth/login.ts', content: 'export function login() {}' }],
      fileCount: 1,
      contentChars: 27,
      updatedAt: 1,
    };
    renderChip();
    await userEvent.click(screen.getByRole('button', { name: 'View attached codesketch' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent(/export function login/);
    });
    expect(screen.getAllByText('src/auth/login.ts').length).toBeGreaterThan(0);
  });

  it('shows a loading state while the draft loads', async () => {
    renderChip();
    await userEvent.click(screen.getByRole('button', { name: 'View attached codesketch' }));
    expect(await screen.findByText(/Loading codesketch files/)).toBeInTheDocument();
  });

  it('shows an inline error when the draft cannot load', async () => {
    mocks.queryError = true;
    renderChip();
    await userEvent.click(screen.getByRole('button', { name: 'View attached codesketch' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.length).toBeGreaterThan(0);
    expect(screen.queryByText(/This codesketch has no files/)).toBeNull();
  });
});

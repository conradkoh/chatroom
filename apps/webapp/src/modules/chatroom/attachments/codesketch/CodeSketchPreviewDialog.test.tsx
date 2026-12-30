import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadCodeSketch } from './buildCodeSketchFile';
import { CodeSketchPreviewDialog } from './CodeSketchPreviewDialog';

const mocks = vi.hoisted(() => ({
  createDraft: vi.fn().mockResolvedValue({ draftId: 'copy-1' }),
}));

vi.mock('./buildCodeSketchFile', () => ({
  downloadCodeSketch: vi.fn(),
  buildCodeSketchZip: vi.fn(),
  codeSketchDownloadName: vi.fn((n: string) => `${n}.codesketch`),
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { codesketches: { createDraft: 'codesketches:createDraft' } },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.createDraft,
}));

const FILES = [
  { path: 'src/auth/login.ts', content: 'export function login() {}' },
  { path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
];

describe('CodeSketchPreviewDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createDraft.mockResolvedValue({ draftId: 'copy-1' });
  });

  it('renders tree and read-only content with no textarea', () => {
    render(<CodeSketchPreviewDialog open onClose={vi.fn()} name="Auth redesign" files={FILES} />);
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(screen.getAllByText('src/auth/login.ts').length).toBeGreaterThan(0);
    expect(screen.getByText(/export function login/)).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('download calls downloadCodeSketch once', async () => {
    render(<CodeSketchPreviewDialog open onClose={vi.fn()} name="Auth redesign" files={FILES} />);
    await userEvent.click(screen.getByRole('button', { name: /Download/ }));
    expect(vi.mocked(downloadCodeSketch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(downloadCodeSketch)).toHaveBeenCalledWith('Auth redesign', FILES);
  });

  it('copy success shows confirmation and disables button', async () => {
    render(<CodeSketchPreviewDialog open onClose={vi.fn()} name="Auth redesign" files={FILES} />);
    await userEvent.click(screen.getByRole('button', { name: /Copy to my drafts/ }));
    await waitFor(() =>
      expect(screen.getByText('A copy is in your drafts.')).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: /Copy to my drafts/ })).toBeDisabled();
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Auth redesign (copy)' })
    );
  });

  it('download failure shows inline alert and copy stays enabled', async () => {
    vi.mocked(downloadCodeSketch).mockImplementation(() => {
      throw new Error('boom');
    });
    render(<CodeSketchPreviewDialog open onClose={vi.fn()} name="Auth redesign" files={FILES} />);
    await userEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent?.length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: /Copy to my drafts/ })).not.toBeDisabled();
  });
});

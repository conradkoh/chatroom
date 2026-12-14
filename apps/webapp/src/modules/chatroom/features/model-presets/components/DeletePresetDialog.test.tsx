import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DeletePresetDialog } from './DeletePresetDialog';
import type { AgentModelPresetSummary, DeleteAgentModelPresetResult } from '../types/modelPresets';

const DEEP = { presetId: 'preset-deep', name: 'Deep work' } as AgentModelPresetSummary;

function renderDialog(
  overrides: {
    preset?: AgentModelPresetSummary | null;
    onDelete?: (
      presetId: AgentModelPresetSummary['presetId']
    ) => Promise<DeleteAgentModelPresetResult>;
    onClose?: () => void;
  } = {}
) {
  const onClose = overrides.onClose ?? vi.fn();
  const onDelete = overrides.onDelete ?? vi.fn(async () => ({ outcome: 'deleted' as const }));
  const finalFocusRef = { current: null };
  const view = render(
    <DeletePresetDialog
      preset={overrides.preset === undefined ? DEEP : overrides.preset}
      finalFocusRef={finalFocusRef}
      onClose={onClose}
      onDelete={onDelete}
    />
  );
  return { ...view, onDelete, onClose };
}

describe('DeletePresetDialog', () => {
  it('names the preset in the title and explains what stays', () => {
    renderDialog();

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Delete preset “Deep work”?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The preset is removed for this machine and team. Every agent keeps its current harness and model.'
      )
    ).toBeInTheDocument();
  });

  it('focuses Cancel first', async () => {
    renderDialog();

    await waitFor(() => expect(screen.getByTestId('preset-delete-cancel')).toHaveFocus());
  });

  it('cancels without a write', async () => {
    const { onDelete, onClose } = renderDialog();

    await userEvent.click(screen.getByTestId('preset-delete-cancel'));

    expect(onDelete).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape without a write', async () => {
    const { onDelete, onClose } = renderDialog();
    await waitFor(() => expect(screen.getByTestId('preset-delete-cancel')).toHaveFocus());

    await userEvent.keyboard('{Escape}');

    expect(onDelete).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the deleting state and blocks a second delete', async () => {
    let resolve!: (result: DeleteAgentModelPresetResult) => void;
    const onDelete = vi.fn(
      () =>
        new Promise<DeleteAgentModelPresetResult>((done) => {
          resolve = done;
        })
    );
    const { onClose } = renderDialog({ onDelete });

    await userEvent.click(screen.getByTestId('preset-delete-confirm'));

    expect(onDelete).toHaveBeenCalledWith(DEEP.presetId);
    expect(screen.getByTestId('preset-delete-confirm')).toBeDisabled();
    expect(screen.getByTestId('preset-delete-confirm')).toHaveTextContent('Deleting...');
    expect(screen.getByTestId('preset-delete-cancel')).toBeDisabled();

    await userEvent.click(screen.getByTestId('preset-delete-confirm'));
    expect(onDelete).toHaveBeenCalledTimes(1);

    resolve({ outcome: 'deleted' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('treats not_found as a successful close', async () => {
    const onDelete = vi.fn(async () => ({ outcome: 'not_found' as const }));
    const { onClose } = renderDialog({ onDelete });

    await userEvent.click(screen.getByTestId('preset-delete-confirm'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('keeps the dialog open with an inline error after a throw', async () => {
    const onDelete = vi.fn(async () => {
      throw new Error('transport');
    });
    const { onClose } = renderDialog({ onDelete });

    await userEvent.click(screen.getByTestId('preset-delete-confirm'));

    expect(await screen.findByTestId('preset-delete-error')).toHaveTextContent(
      'Could not delete the preset.'
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('preset-delete-confirm')).toBeEnabled();
    expect(screen.getByTestId('preset-delete-confirm')).toHaveTextContent('Delete preset');
  });

  it('returns focus to the trigger after a successful delete', async () => {
    function Harness() {
      const [preset, setPreset] = useState<AgentModelPresetSummary | null>(DEEP);
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={triggerRef} type="button">
            Preset trigger
          </button>
          <DeletePresetDialog
            preset={preset}
            finalFocusRef={triggerRef}
            onClose={() => setPreset(null)}
            onDelete={async () => ({ outcome: 'deleted' })}
          />
        </>
      );
    }
    render(<Harness />);

    await userEvent.click(screen.getByTestId('preset-delete-confirm'));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Preset trigger' })).toHaveFocus()
    );
  });
});

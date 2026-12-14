import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SavePresetDialog } from './SavePresetDialog';
import type {
  AgentModelPresetLimitValues,
  AgentModelPresetSummary,
  WriteAgentModelPresetResult,
} from '../types/modelPresets';

const LIMITS: AgentModelPresetLimitValues = { nameMaxLength: 40, presetLimit: 20 };

const DEEP = { presetId: 'preset-deep', name: 'Deep' } as AgentModelPresetSummary;
const FAST = { presetId: 'preset-fast', name: 'Fast' } as AgentModelPresetSummary;

async function renderDialog(
  overrides: {
    initialName?: string;
    presets?: readonly AgentModelPresetSummary[];
    limits?: AgentModelPresetLimitValues;
    onSubmit?: (name: string) => Promise<WriteAgentModelPresetResult>;
    onClose?: () => void;
  } = {}
) {
  const finalFocusRef = { current: null };
  const onSubmit: (name: string) => Promise<WriteAgentModelPresetResult> =
    overrides.onSubmit ??
    (async () =>
      ({ outcome: 'saved', presetId: 'preset-new', name: 'Deep work', replaced: false }) as never);
  const onClose = overrides.onClose ?? vi.fn();
  const view = render(
    <SavePresetDialog
      open
      initialName={overrides.initialName ?? ''}
      limits={overrides.limits ?? LIMITS}
      presets={overrides.presets ?? [DEEP, FAST]}
      finalFocusRef={finalFocusRef}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
  // The dialog owns initial focus; wait for it so typing cannot race the auto-focus.
  await waitFor(() => expect(nameInput()).toHaveFocus());
  return { ...view, onSubmit, onClose, finalFocusRef };
}

const nameInput = () => screen.getByTestId('preset-name-input') as HTMLInputElement;
const submit = () => screen.getByTestId('preset-save-submit');

describe('SavePresetDialog', () => {
  it('focuses the name input on open and starts with an empty disabled submit', async () => {
    await renderDialog();

    expect(nameInput()).toHaveFocus();
    expect(nameInput()).toHaveValue('');
    expect(submit()).toBeDisabled();
    expect(screen.getByRole('heading', { name: 'Save preset' })).toBeInTheDocument();
  });

  it('prefills and selects the name in update mode', async () => {
    await renderDialog({ initialName: 'Deep' });

    expect(nameInput()).toHaveValue('Deep');
    await waitFor(() => {
      expect(nameInput().selectionStart).toBe(0);
      expect(nameInput().selectionEnd).toBe('Deep'.length);
    });
    expect(screen.getByRole('heading', { name: 'Update preset' })).toBeInTheDocument();

    await userEvent.keyboard('X');
    expect(nameInput()).toHaveValue('X');
  });

  it('counts trimmed characters against the backend limit', async () => {
    await renderDialog();

    await userEvent.type(nameInput(), '  Deep work  ');

    expect(screen.getByTestId('preset-name-counter')).toHaveTextContent('9/40');
    expect(submit()).toBeEnabled();
  });

  it('blocks a name longer than the backend limit', async () => {
    await renderDialog();

    await userEvent.type(nameInput(), 'x'.repeat(41));

    expect(screen.getByTestId('preset-name-error')).toHaveTextContent(
      'Use 40 characters or fewer.'
    );
    expect(screen.getByTestId('preset-name-counter')).toHaveClass('text-chatroom-status-error');
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(submit()).toBeDisabled();
  });

  it('accepts exactly the backend limit', async () => {
    await renderDialog();

    await userEvent.type(nameInput(), 'x'.repeat(40));

    expect(submit()).toBeEnabled();
  });

  it('shows the replace warning with the stored case and switches the label', async () => {
    await renderDialog();

    await userEvent.type(nameInput(), 'deep');

    expect(screen.getByRole('heading', { name: 'Update preset' })).toBeInTheDocument();
    expect(screen.getByTestId('preset-replace-warning')).toHaveTextContent(
      'A preset named “Deep” exists. Saving replaces it for this machine and team.'
    );
    expect(submit()).toHaveTextContent('Update preset');
  });

  it('blocks a new name at the preset limit but still allows a replacement', async () => {
    const presets = Array.from(
      { length: LIMITS.presetLimit },
      (_, index) =>
        ({ presetId: `preset-${index}`, name: `Preset ${index}` }) as AgentModelPresetSummary
    );
    await renderDialog({ presets });

    await userEvent.type(nameInput(), 'New preset');

    expect(screen.getByTestId('preset-limit-warning')).toHaveTextContent(
      'You have 20 presets. Delete one before you save a new preset.'
    );
    expect(submit()).toBeDisabled();

    await userEvent.clear(nameInput());
    await userEvent.type(nameInput(), 'preset 4');

    expect(screen.queryByTestId('preset-limit-warning')).toBeNull();
    expect(submit()).toBeEnabled();
  });

  it('shows the saving state and blocks a second submit', async () => {
    let resolve!: (result: WriteAgentModelPresetResult) => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<WriteAgentModelPresetResult>((done) => {
          resolve = done;
        })
    );
    const { onClose } = await renderDialog({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submit());

    expect(submit()).toBeDisabled();
    expect(submit()).toHaveTextContent('Saving...');
    expect(screen.getByTestId('preset-save-cancel')).toBeDisabled();

    await userEvent.click(submit());
    expect(onSubmit).toHaveBeenCalledTimes(1);

    resolve({
      outcome: 'saved',
      presetId: 'preset-new',
      name: 'Deep work',
      replaced: false,
    } as never);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it.each([
    ['invalid_name', { outcome: 'invalid_name', message: 'Use a valid name.', limits: LIMITS }],
    ['limit_reached', { outcome: 'limit_reached', message: 'You have 20 presets.', limit: 20 }],
    ['no_configuration', { outcome: 'no_configuration', message: 'No saved configuration.' }],
  ])('renders the %s message verbatim and stays open', async (outcome, result) => {
    const onSubmit = vi.fn(async () => result as WriteAgentModelPresetResult);
    const { onClose } = await renderDialog({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submit());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      (result as { message: string }).message
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('preset-save-dialog')).toHaveAttribute('data-open');
    expect(outcome).toBeTruthy();
  });

  it('renders an unavailable reason verbatim', async () => {
    const onSubmit = vi.fn(
      async () =>
        ({
          outcome: 'unavailable',
          reason: { code: 'inactive_workspace', message: 'The workspace is not active.' },
        }) as WriteAgentModelPresetResult
    );
    await renderDialog({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submit());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      'The workspace is not active.'
    );
  });

  it('reports an unexpected failure and enables the primary again', async () => {
    const onSubmit = vi.fn(async () => {
      throw new Error('transport');
    });
    await renderDialog({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submit());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      'Could not save the preset.'
    );
    expect(submit()).toBeEnabled();
  });

  it('returns focus to the opener after a successful save', async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      const openerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={openerRef} type="button">
            Opener
          </button>
          <SavePresetDialog
            open={open}
            initialName=""
            limits={LIMITS}
            presets={[DEEP, FAST]}
            finalFocusRef={openerRef}
            onClose={() => setOpen(false)}
            onSubmit={async () =>
              ({
                outcome: 'saved',
                presetId: 'preset-new',
                name: 'Deep work',
                replaced: false,
              }) as never
            }
          />
        </>
      );
    }
    render(<Harness />);

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submit());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus());
  });
});

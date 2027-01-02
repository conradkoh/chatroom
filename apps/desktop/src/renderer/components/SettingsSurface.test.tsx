// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsSurface, type DaemonIssue } from './SettingsSurface';
import { SHELL_COPY } from '../../shared/shell-contract';
import type { SaveSettingsResponse, SettingsValues } from '../../shared/shell-contract';

type OnSave = (values: SettingsValues) => Promise<SaveSettingsResponse>;

const SAVED: SettingsValues = {
  chatroomUrl: 'http://localhost:3000',
  daemonUrl: 'http://127.0.0.1:18765',
};

afterEach(() => {
  cleanup();
});

function renderSurface(
  overrides: { onSave?: OnSave; onClose?: () => void; daemonIssue?: DaemonIssue | null } = {}
) {
  const onSave =
    overrides.onSave ?? vi.fn<OnSave>(async (values) => ({ ok: true, settings: values }));
  const onClose = overrides.onClose ?? vi.fn();
  render(
    <SettingsSurface
      saved={SAVED}
      daemonIssue={overrides.daemonIssue ?? null}
      onSave={onSave}
      onClose={onClose}
    />
  );
  return { onSave, onClose };
}

function chatroomInput(): HTMLInputElement {
  return screen.getByLabelText(SHELL_COPY.chatroomUrlLabel) as HTMLInputElement;
}

function daemonInput(): HTMLInputElement {
  return screen.getByLabelText(SHELL_COPY.daemonUrlLabel) as HTMLInputElement;
}

function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: SHELL_COPY.save });
}

describe('SettingsSurface', () => {
  it('shows the saved values, hints, description, empty feedback and disabled Save', () => {
    renderSurface();

    expect(screen.getByRole('heading', { name: SHELL_COPY.settingsTitle })).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.settingsDescription)).toBeInTheDocument();
    expect(chatroomInput()).toHaveValue(SAVED.chatroomUrl);
    expect(daemonInput()).toHaveValue(SAVED.daemonUrl);
    expect(screen.getByText(SHELL_COPY.chatroomUrlHint)).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.daemonUrlHint)).toBeInTheDocument();
    expect(document.activeElement).toBe(chatroomInput());
    expect(screen.queryByText(SHELL_COPY.unsaved)).not.toBeInTheDocument();
    expect(screen.queryByText(SHELL_COPY.saved)).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('enables Save and shows Unsaved changes after typing, then saves trimmed values', async () => {
    const onSave = vi.fn<OnSave>(async (values) => ({ ok: true, settings: values }));
    renderSurface({ onSave });

    fireEvent.change(chatroomInput(), { target: { value: '  http://localhost:4000  ' } });

    expect(screen.getByText(SHELL_COPY.unsaved)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        chatroomUrl: 'http://localhost:4000',
        daemonUrl: SAVED.daemonUrl,
      })
    );
    await waitFor(() => expect(screen.getByText(SHELL_COPY.saved)).toBeInTheDocument());
    expect(chatroomInput()).toHaveValue('http://localhost:4000');
    expect(saveButton()).toBeDisabled();

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:5000' } });
    expect(screen.getByText(SHELL_COPY.unsaved)).toBeInTheDocument();
    expect(screen.queryByText(SHELL_COPY.saved)).not.toBeInTheDocument();
  });

  it('submits when Enter is pressed in a field', async () => {
    const onSave = vi.fn<OnSave>(async (values) => ({ ok: true, settings: values }));
    renderSurface({ onSave });

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });
    fireEvent.submit(chatroomInput().form as HTMLFormElement);

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        chatroomUrl: 'http://localhost:4000',
        daemonUrl: SAVED.daemonUrl,
      })
    );
  });

  it('shows the write failure alert and keeps Save enabled for retry', async () => {
    const onSave = vi.fn<OnSave>(async () => ({
      ok: false,
      reason: 'write_failed',
      code: 'SETTINGS_WRITE_FAILED',
    }));
    renderSurface({ onSave });

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(SHELL_COPY.saveFailed));
    expect(chatroomInput()).toHaveValue('http://localhost:4000');
    expect(saveButton()).toBeEnabled();
  });

  it('shows Saving… and disables Save, Close and both inputs while the save is pending', async () => {
    let resolveSave: (value: SaveSettingsResponse) => void = () => undefined;
    const onSave = vi.fn<OnSave>(
      () =>
        new Promise<SaveSettingsResponse>((resolve) => {
          resolveSave = resolve;
        })
    );
    const onClose = vi.fn();
    renderSurface({ onSave, onClose });

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(screen.getByRole('button', { name: SHELL_COPY.saving })).toBeDisabled()
    );
    expect(screen.getByRole('button', { name: SHELL_COPY.close })).toBeDisabled();
    expect(chatroomInput()).toBeDisabled();
    expect(daemonInput()).toBeDisabled();

    fireEvent.keyDown(chatroomInput(), { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    resolveSave({
      ok: true,
      settings: { chatroomUrl: 'http://localhost:4000', daemonUrl: SAVED.daemonUrl },
    });
    await waitFor(() => expect(screen.getByText(SHELL_COPY.saved)).toBeInTheDocument());
  });

  it('rejects a non-http(s) chatroom URL inline, marks the input invalid and focuses it', async () => {
    const { onSave } = renderSurface();

    fireEvent.change(chatroomInput(), { target: { value: 'localhost:3000' } });
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(screen.getByText('Use an http:// or https:// URL.')).toBeInTheDocument()
    );
    const input = chatroomInput();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toBe(
      'settings-chatroom-url-hint settings-chatroom-url-error'
    );
    expect(
      screen.getByText('Use an http:// or https:// URL.').closest('[role="alert"]')
    ).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects an empty daemon URL with Enter a URL.', async () => {
    const { onSave } = renderSurface();

    fireEvent.change(daemonInput(), { target: { value: '   ' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByText('Enter a URL.')).toBeInTheDocument());
    expect(daemonInput()).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(daemonInput());
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows both field errors and focuses the chatroom field first', async () => {
    const { onSave } = renderSurface();

    fireEvent.change(chatroomInput(), { target: { value: 'localhost:3000' } });
    fireEvent.change(daemonInput(), { target: { value: '   ' } });
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(screen.getByText('Use an http:// or https:// URL.')).toBeInTheDocument()
    );
    expect(screen.getByText('Enter a URL.')).toBeInTheDocument();
    expect(document.activeElement).toBe(chatroomInput());
    expect(onSave).not.toHaveBeenCalled();
  });

  it('clears a field error live after a failed Save', async () => {
    renderSurface();

    fireEvent.change(chatroomInput(), { target: { value: 'localhost:3000' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByText('Use an http:// or https:// URL.')).toBeInTheDocument()
    );

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });

    expect(screen.queryByText('Use an http:// or https:// URL.')).not.toBeInTheDocument();
    expect(chatroomInput()).not.toHaveAttribute('aria-invalid');
  });

  it('shows an invalid field returned by the main process and focuses it', async () => {
    const onSave = vi.fn<OnSave>(async () => ({
      ok: false,
      reason: 'invalid',
      field: 'daemonUrl',
      code: 'URL_MALFORMED',
    }));
    renderSurface({ onSave });

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(
        screen.getByText('Enter a valid URL, for example http://localhost:3000.')
      ).toBeInTheDocument()
    );
    expect(daemonInput()).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(daemonInput());
  });

  it('shows the daemon URL issue hint and focuses the daemon field on mount', () => {
    const issue: DaemonIssue = {
      checkedUrl: SAVED.daemonUrl,
      message: 'The daemon URL is not on this machine. Use 127.0.0.1, localhost, or [::1].',
    };
    renderSurface({ daemonIssue: issue });

    const hint = screen.getByText(issue.message);
    expect(hint).toHaveAttribute('id', 'settings-daemon-url-issue');
    expect(hint.className).toContain('text-chatroom-status-warning');
    expect(daemonInput().getAttribute('aria-describedby')).toBe(
      'settings-daemon-url-hint settings-daemon-url-issue'
    );
    expect(document.activeElement).toBe(daemonInput());
  });

  it('hides the daemon URL issue hint while the draft differs from the checked URL', () => {
    const issue: DaemonIssue = {
      checkedUrl: SAVED.daemonUrl,
      message: 'The daemon URL is not on this machine.',
    };
    renderSurface({ daemonIssue: issue });

    fireEvent.change(daemonInput(), { target: { value: 'http://127.0.0.1:28765' } });

    expect(screen.queryByText(issue.message)).not.toBeInTheDocument();
    expect(daemonInput().getAttribute('aria-describedby')).toBe('settings-daemon-url-hint');
  });

  it('closes on Escape and on the Close button', () => {
    const onClose = vi.fn();
    renderSurface({ onClose });

    fireEvent.keyDown(chatroomInput(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.close }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closes on Escape when save disables the Save button and focus falls to document.body', async () => {
    const onSave = vi.fn<OnSave>(async (values) => ({ ok: true, settings: values }));
    const onClose = vi.fn();
    renderSurface({ onSave, onClose });

    fireEvent.change(chatroomInput(), { target: { value: 'http://localhost:4000' } });
    // A mouse click on Save focuses the button; a disabled button drops focus to document.body.
    saveButton().focus();
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByText(SHELL_COPY.saved)).toBeInTheDocument());
    expect(saveButton()).toBeDisabled();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape from an element outside the surface root', () => {
    const onClose = vi.fn();
    const onSave = vi.fn<OnSave>(async (values) => ({ ok: true, settings: values }));
    render(
      <>
        <button type="button">Outside</button>
        <SettingsSurface saved={SAVED} daemonIssue={null} onSave={onSave} onClose={onClose} />
      </>
    );
    const outside = screen.getByRole('button', { name: 'Outside' });

    fireEvent.keyDown(outside, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

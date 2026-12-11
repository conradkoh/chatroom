import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LoginWithCode } from './LoginWithCode';

/**
 * Boundary mocks only: the Convex session mutation and the Next router.
 * The component under test is exercised for real.
 */
const mocks = vi.hoisted(() => ({
  verifyLoginCode: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.verifyLoginCode,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('LoginWithCode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/login/code');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function submitCode(code: string) {
    await userEvent.type(screen.getByLabelText('Enter login code'), code);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  }

  // ─── Manual entry (kept) ─────────────────────────────────────────────────

  it('shows a rejected code once as visible alert text and does not redirect', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({ success: false, message: 'Code expired.' });

    render(<LoginWithCode />);
    await submitCode('abcd1234');

    expect(mocks.verifyLoginCode).toHaveBeenCalledWith({ code: 'ABCD1234' });
    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('Code expired.');
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('shows a failed verification request as alert text and does not redirect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.verifyLoginCode.mockRejectedValueOnce(new Error('boom'));

    render(<LoginWithCode />);
    await submitCode('abcd1234');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to verify code. Please try again.');
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('keeps the manual form and makes zero calls when there is no link intent', () => {
    render(<LoginWithCode />);

    expect(screen.getByLabelText('Enter login code')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    expect(
      screen.getByText('Enter the 8-character code from your other device')
    ).toBeInTheDocument();
    expect(mocks.verifyLoginCode).not.toHaveBeenCalled();
  });

  it('shows the signed-in name, then replaces the route after 1000 ms', async () => {
    vi.useFakeTimers();
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: true,
      message: 'ok',
      user: { name: 'Ada' },
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Signed in as Ada. Redirecting to the app...')).toBeInTheDocument();
    expect(
      screen.queryByText('Enter the 8-character code from your other device')
    ).not.toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(mocks.replace).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mocks.replace).toHaveBeenCalledWith('/app');
    expect(mocks.push).not.toHaveBeenCalled();
  });

  // ─── Link intent ─────────────────────────────────────────────────────────

  it('verifies a valid link once and disables the form while verifying', async () => {
    const pending = deferred<unknown>();
    mocks.verifyLoginCode.mockReturnValueOnce(pending.promise);

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    expect(await screen.findByText('Signing you in...')).toBeInTheDocument();
    expect(mocks.verifyLoginCode).toHaveBeenCalledTimes(1);
    expect(mocks.verifyLoginCode).toHaveBeenCalledWith({ code: 'ABCD1234' });
    expect(screen.getByLabelText('Enter login code')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toHaveAttribute('aria-busy', 'true');
    // The helper row is empty while verifying, and the status row describes the field.
    expect(
      screen.queryByText('Enter the 8-character code from your other device')
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Enter login code')).toHaveAttribute(
      'aria-describedby',
      'code-status'
    );
  });

  it('verifies once under Strict Mode', async () => {
    mocks.verifyLoginCode.mockResolvedValue({
      success: true,
      message: 'ok',
      user: { name: 'Ada' },
    });

    render(
      <StrictMode>
        <LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />
      </StrictMode>
    );

    expect(
      await screen.findByText('Signed in as Ada. Redirecting to the app...')
    ).toBeInTheDocument();
    expect(mocks.verifyLoginCode).toHaveBeenCalledTimes(1);
  });

  it('shows the expired copy and prefills the enabled form', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'code_expired',
      message: 'This login code has expired',
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This login link expired after 1 minute. Run "chatroom auth login-url" to create a new link.'
    );
    expect(screen.getByLabelText('Enter login code')).toHaveValue('ABCD-1234');
    expect(screen.getByLabelText('Enter login code')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('shows the invalid copy for a second use', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'invalid_code',
      message: 'Invalid login code',
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This login link is no longer valid. It may already have been used. Run "chatroom auth login-url" to create a new link.'
    );
  });

  it('shows the malformed copy, makes zero calls, and prefills the code', () => {
    render(<LoginWithCode linkIntent={{ kind: 'malformed', code: 'SHORT' }} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'This login link is not valid. Run "chatroom auth login-url" to create a new link.'
    );
    expect(mocks.verifyLoginCode).not.toHaveBeenCalled();
    // The prefill uses the same formatter as typed input, so five characters gain a dash.
    expect(screen.getByLabelText('Enter login code')).toHaveValue('SHOR-T');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('shows the backend rate-limit message and the formatted wait', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'rate_limited',
      message: 'Too many failed attempts. Please try again in 872 seconds.',
      retryAfter: 872,
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many failed attempts. Please try again in 872 seconds.');
    expect(alert).toHaveTextContent('Try again in 14:32.');
    expect(mocks.verifyLoginCode).toHaveBeenCalledTimes(1);
  });

  it('shows the account-missing copy', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'user_not_found',
      message: 'User not found',
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This login link belongs to an account that no longer exists.'
    );
  });

  it('shows the network copy when the mutation rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.verifyLoginCode.mockRejectedValueOnce(new Error('boom'));

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Could not verify the login link. Check your connection, then try again or run "chatroom auth login-url" for a new link.'
    );
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('shows the disabled copy and hides the code form', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'feature_disabled',
      message: 'Disabled',
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Login is disabled on this deployment.'
    );
    expect(screen.queryByLabelText('Enter login code')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  });

  it('clears a link failure and restores the hint when the user edits the code', async () => {
    mocks.verifyLoginCode.mockResolvedValueOnce({
      success: false,
      reason: 'invalid_code',
      message: 'Invalid login code',
    });

    render(<LoginWithCode linkIntent={{ kind: 'valid', code: 'ABCD1234' }} />);
    await screen.findByRole('alert');

    await userEvent.clear(screen.getByLabelText('Enter login code'));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.getByText('Enter the 8-character code from your other device')
    ).toBeInTheDocument();
  });
});

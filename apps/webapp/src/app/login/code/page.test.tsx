import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LoginCodePage from './page';

const harness = vi.hoisted(() => ({
  featureFlags: { disableLogin: false },
  authState: { state: 'unauthenticated' } as { state: string } | undefined,
  verifyLoginCode: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('@workspace/backend/config/featureFlags', () => ({
  featureFlags: harness.featureFlags,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: harness.push, replace: harness.replace }),
}));

vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: () => harness.authState,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => harness.verifyLoginCode,
}));

/** Sets the browser URL so the page can read the fragment under test. */
function setUrl(path: string) {
  window.history.replaceState({}, '', path);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('LoginCodePage', () => {
  beforeEach(() => {
    harness.featureFlags.disableLogin = false;
    harness.authState = { state: 'unauthenticated' };
    harness.verifyLoginCode.mockReset();
    harness.push.mockClear();
    harness.replace.mockClear();
    setUrl('/login/code');
  });

  it('verifies a fragment code once, clears the hash, and replaces the route', async () => {
    harness.verifyLoginCode.mockResolvedValue({
      success: true,
      message: 'ok',
      user: { name: 'Ada' },
    });
    setUrl('/login/code#code=ABCD-1234');

    render(<LoginCodePage />);

    expect(
      await screen.findByText('Signed in as Ada. Redirecting to the app...')
    ).toBeInTheDocument();
    expect(harness.verifyLoginCode).toHaveBeenCalledTimes(1);
    expect(harness.verifyLoginCode).toHaveBeenCalledWith({ code: 'ABCD1234' });
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/login/code');

    await vi.waitFor(() => expect(harness.replace).toHaveBeenCalledWith('/app'), {
      timeout: 2000,
    });
    expect(harness.push).not.toHaveBeenCalled();
  });

  it('clears the hash before the verification resolves', async () => {
    const pending = deferred<unknown>();
    harness.verifyLoginCode.mockReturnValueOnce(pending.promise);
    setUrl('/login/code#code=ABCD-1234');

    render(<LoginCodePage />);

    expect(await screen.findByText('Signing you in...')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/login/code');

    await act(async () => {
      pending.resolve({ success: true, message: 'ok', user: { name: 'Ada' } });
      await pending.promise;
    });
    expect(
      await screen.findByText('Signed in as Ada. Redirecting to the app...')
    ).toBeInTheDocument();
  });

  it('renders the malformed copy, makes zero calls, and clears the hash', () => {
    setUrl('/login/code#code=SHORT');

    render(<LoginCodePage />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'This login link is not valid. Run "chatroom auth login-url" to create a new link.'
    );
    expect(harness.verifyLoginCode).not.toHaveBeenCalled();
    // The prefill uses the same formatter as typed input, so five characters gain a dash.
    expect(screen.getByLabelText('Enter login code')).toHaveValue('SHOR-T');
    expect(window.location.hash).toBe('');
  });

  it('shows the manual form, focuses the input, and makes zero calls without a fragment', () => {
    render(<LoginCodePage />);

    expect(
      screen.getByText('Enter the 8-character code from your other device')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Enter login code')).toHaveValue('');
    expect(screen.getByLabelText('Enter login code')).toHaveFocus();
    expect(harness.verifyLoginCode).not.toHaveBeenCalled();
  });

  it('redirects an authenticated visitor without consuming the code', () => {
    harness.authState = { state: 'authenticated' };
    setUrl('/login/code#code=ABCD-1234');

    render(<LoginCodePage />);

    expect(harness.push).toHaveBeenCalledWith('/app');
    expect(harness.verifyLoginCode).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('shows the login-disabled card and hides the code form', () => {
    harness.featureFlags.disableLogin = true;

    render(<LoginCodePage />);

    expect(screen.getByRole('heading', { name: 'Login Disabled' })).toBeInTheDocument();
    expect(screen.getByText('Login is disabled on this deployment.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enter login code')).not.toBeInTheDocument();
    expect(harness.verifyLoginCode).not.toHaveBeenCalled();
  });

  it('shows the loading shell while the auth state is undefined', () => {
    harness.authState = undefined;

    render(<LoginCodePage />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enter login code')).not.toBeInTheDocument();
  });

  it('verifies once under Strict Mode', async () => {
    harness.verifyLoginCode.mockResolvedValue({
      success: true,
      message: 'ok',
      user: { name: 'Ada' },
    });
    setUrl('/login/code#code=ABCD-1234');

    render(
      <StrictMode>
        <LoginCodePage />
      </StrictMode>
    );

    expect(
      await screen.findByText('Signed in as Ada. Redirecting to the app...')
    ).toBeInTheDocument();
    expect(harness.verifyLoginCode).toHaveBeenCalledTimes(1);
  });

  it('links back to the login options', () => {
    render(<LoginCodePage />);

    expect(screen.getByRole('link', { name: /Back to login options/ })).toHaveAttribute(
      'href',
      '/login'
    );
  });
});

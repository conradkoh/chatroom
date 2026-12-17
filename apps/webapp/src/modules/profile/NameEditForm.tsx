'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useQuery } from 'convex/react';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { ChevronDown, X } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useAuthState, useCurrentUser } from '@/modules/auth/AuthProvider';
import { ConnectButton } from '@/modules/auth/ConnectButton';
import {
  buildGoogleOAuthUrl,
  createOAuthState,
  redirectToGoogleOAuth,
} from '@/modules/auth/google-oauth';
import { GoogleIcon } from '@/modules/auth/GoogleIcon';

interface _DisconnectDialogState {
  isOpen: boolean;
  providerId: string;
  providerName: string;
  isDisconnecting: boolean;
}

interface _GoogleProviderInfo {
  id: string;
  name: string;
  icon: React.ReactNode;
  isConnected: boolean;
  connectedEmail?: string;
}

interface _GoogleAccountContext {
  showDisconnectConfirmation: (providerId: string, providerName: string) => void;
  handleGoogleConnect: () => Promise<void>;
  isConnectingGoogle: boolean;
  googleConnectError: string | null;
  googleAuthAvailable: boolean;
  authMethod: string | undefined;
  googleProvider: _GoogleProviderInfo;
  handleDisconnectClick: () => void;
}

/**
 * Name edit form component allowing users to update their display name.
 * Supports different user types (Google, anonymous, full account) with appropriate messaging.
 */
// fallow-ignore-next-line complexity
export function NameEditForm() {
  const currentUser = useCurrentUser();
  const authState = useAuthState();
  const authMethod = authState?.state === 'authenticated' ? authState.authMethod : undefined;

  // Get Google auth availability
  const googleAuthAvailable = useQuery(api.auth.google.getConfig);
  const isGoogleAuthAvailable = googleAuthAvailable?.enabled ?? false;

  // State for editing
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // State for Google connection
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [googleConnectError, setGoogleConnectError] = useState<string | null>(null);

  // State for disconnect confirmation dialog
  const [disconnectDialog, setDisconnectDialog] = useState<_DisconnectDialogState>({
    isOpen: false,
    providerId: '',
    providerName: '',
    isDisconnecting: false,
  });
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  // Convex mutations
  const updateUserName = useSessionMutation(api.auth.updateUserName);
  const disconnectGoogle = useSessionMutation(api.auth.google.disconnectGoogle);
  const createConnectRequest = useSessionMutation(api.auth.google.createConnectRequest);

  const prevUserNameRef = useRef(currentUser?.name);
  if (prevUserNameRef.current !== currentUser?.name) {
    prevUserNameRef.current = currentUser?.name;
    if (currentUser?.name) {
      setName(currentUser.name);
    }
  }

  // Handle name change
  const handleNameChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setName(e.target.value);
    setError(null);
  }, []);

  // Handle form submission
  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!name.trim()) {
        setError('Name cannot be empty');
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const result = await updateUserName({ newName: name.trim() });
        if (!result.success) {
          setError(result.message);
          return;
        }
        setIsEditing(false);
      } catch (_error) {
        setError('Failed to update name. Please try again.');
      } finally {
        setIsLoading(false);
      }
    },
    [name, updateUserName]
  );

  // Handle cancel editing
  const handleCancel = useCallback(() => {
    setIsEditing(false);
    setName(currentUser?.name || '');
    setError(null);
  }, [currentUser?.name]);

  // Handle start editing
  const startEditing = useCallback(() => {
    setIsEditing(true);
  }, []);

  // Handle Google connection
  const handleGoogleConnect = useCallback(async () => {
    setIsConnectingGoogle(true);
    setGoogleConnectError(null);
    try {
      // Generate redirect URI from current window location
      if (typeof window === 'undefined') {
        throw new Error('Window is not available');
      }

      const redirectUri = `${window.location.origin}/api/auth/google/callback`;

      // Create a connect request in the backend for connect flow
      const result = await createConnectRequest({ redirectUri });

      const state = createOAuthState('connect', result.connectId, '/app/profile');
      const authUrl = buildGoogleOAuthUrl({
        clientId: googleAuthAvailable?.clientId || '',
        redirectUri,
        state,
      });

      redirectToGoogleOAuth(authUrl);
    } catch (_error) {
      setGoogleConnectError('Failed to connect Google account');
      setIsConnectingGoogle(false);
    }
  }, [googleAuthAvailable?.clientId, createConnectRequest]);

  // Handle disconnect confirmation
  const showDisconnectConfirmation = useCallback((providerId: string, providerName: string) => {
    setDisconnectError(null);
    setDisconnectDialog({
      isOpen: true,
      providerId,
      providerName,
      isDisconnecting: false,
    });
  }, []);

  // Handle disconnect
  const handleDisconnect = useCallback(async () => {
    if (disconnectDialog.providerId === 'google') {
      setDisconnectError(null);
      setDisconnectDialog((prev) => ({ ...prev, isDisconnecting: true }));
      try {
        await disconnectGoogle();
        setDisconnectDialog({
          isOpen: false,
          providerId: '',
          providerName: '',
          isDisconnecting: false,
        });
      } catch (_error) {
        setDisconnectError('Failed to disconnect Google account');
        setDisconnectDialog((prev) => ({ ...prev, isDisconnecting: false }));
      }
    }
  }, [disconnectDialog.providerId, disconnectGoogle]);

  // Close disconnect dialog. Ignored while disconnecting so a late failure lands in a dialog that is still open.
  const closeDisconnectDialog = useCallback(() => {
    if (disconnectDialog.isDisconnecting) return;
    setDisconnectError(null);
    setDisconnectDialog({
      isOpen: false,
      providerId: '',
      providerName: '',
      isDisconnecting: false,
    });
  }, [disconnectDialog.isDisconnecting]);

  // Memoized Google provider info
  const googleProvider = useMemo(
    () => ({
      id: 'google',
      name: 'Google',
      icon: <GoogleIcon className="mr-2 h-4 w-4" />,
      isConnected: currentUser?.type === 'full' && !!currentUser.google,
      connectedEmail: currentUser?.type === 'full' ? currentUser.google?.email : undefined,
    }),
    [currentUser]
  );

  // Handle disconnect click
  const handleDisconnectClick = useCallback(() => {
    showDisconnectConfirmation(googleProvider.id, googleProvider.name);
  }, [showDisconnectConfirmation, googleProvider.id, googleProvider.name]);

  if (!currentUser) {
    return <div>Loading...</div>;
  }

  const googleAccountContext: _GoogleAccountContext = {
    showDisconnectConfirmation,
    handleGoogleConnect,
    isConnectingGoogle,
    googleConnectError,
    googleAuthAvailable: !!isGoogleAuthAvailable,
    authMethod,
    googleProvider,
    handleDisconnectClick,
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      {_renderHeader(isEditing, startEditing)}

      {/* Main content */}
      {isEditing
        ? _renderEditForm(name, error, isLoading, handleNameChange, handleSubmit, handleCancel)
        : _renderDisplayView(currentUser, googleAccountContext)}

      {/* Disconnect confirmation dialog */}
      <AlertDialog open={disconnectDialog.isOpen} onOpenChange={closeDisconnectDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {disconnectDialog.providerName}</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to disconnect your {disconnectDialog.providerName} account? You
              can reconnect it later if needed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {disconnectError && (
            <p role="alert" className="text-sm text-chatroom-status-error">
              {disconnectError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnectDialog.isDisconnecting}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                // Base UI closes the dialog on click. Keep it open while disconnecting and on failure.
                event.preventBaseUIHandler();
                void handleDisconnect();
              }}
              disabled={disconnectDialog.isDisconnecting}
              className="bg-chatroom-status-error text-chatroom-bg-primary hover:bg-chatroom-status-error/90"
            >
              {disconnectDialog.isDisconnecting ? 'Disconnecting...' : 'Disconnect'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// 5. Internal helper functions
/**
 * Renders the section header with edit button.
 */
function _renderHeader(isEditing: boolean, startEditing: () => void) {
  return (
    <div className="flex justify-between items-center">
      <h2 className="text-xl font-semibold">Your Display Name</h2>
      {!isEditing && (
        <Button variant="outline" size="sm" onClick={startEditing}>
          Edit Name
        </Button>
      )}
    </div>
  );
}

/**
 * Renders the display view showing current user information.
 */
function _renderDisplayView(
  user: NonNullable<
    Extract<NonNullable<ReturnType<typeof useAuthState>>, { state: 'authenticated' }>['user']
  >,
  ctx: _GoogleAccountContext
) {
  return (
    <div className="p-4 bg-chatroom-bg-tertiary/50 rounded-none">
      <div className="flex items-center space-x-3">
        {_renderUserAvatar(user)}
        <div className="flex-1">
          <p className="font-medium">{user.name}</p>
          {_renderUserTypeInfo(user, ctx)}
        </div>
      </div>
    </div>
  );
}

/**
 * Renders the user avatar if available (from any linked account).
 */
function _renderUserAvatar(user: { type: string; google?: { picture?: string }; name: string }) {
  // Check for profile picture from any linked account
  const profilePicture = user.type === 'full' ? user.google?.picture : undefined;

  if (profilePicture) {
    return (
      <img
        src={profilePicture}
        alt={`${user.name}'s profile`}
        width={48}
        height={48}
        className="w-12 h-12 rounded-none"
      />
    );
  }
  return null;
}

/**
 * Renders user type-specific information.
 */
function _renderUserTypeInfo(
  user: { type: string; email?: string; google?: { email?: string } },
  ctx: _GoogleAccountContext
) {
  const {
    showDisconnectConfirmation,
    handleGoogleConnect,
    isConnectingGoogle,
    googleConnectError,
    googleAuthAvailable,
    authMethod,
    googleProvider,
    handleDisconnectClick,
  } = ctx;

  return (
    <div className="mt-3 space-y-4">
      {/* Show email if available */}
      {user.email && (
        <div className="text-sm text-chatroom-text-muted">
          <span className="font-medium">Email:</span> {user.email}
        </div>
      )}

      {/* Show current session info subtly */}
      {authMethod && _renderSessionInfo(authMethod)}

      {/* Third-party accounts section */}
      {_renderThirdPartyAccounts(
        user,
        showDisconnectConfirmation,
        handleGoogleConnect,
        isConnectingGoogle,
        googleConnectError,
        googleAuthAvailable,
        googleProvider,
        handleDisconnectClick
      )}

      {/* Show user type specific info */}
      {_renderUserTypeSpecificInfo(user)}
    </div>
  );
}

/**
 * Renders subtle session information.
 */
function _renderSessionInfo(authMethod: string | undefined) {
  if (!authMethod) return null;

  const sessionLabels = {
    google: 'Active Google session',
    login_code: 'Signed in with code',
    recovery_code: 'Signed in with recovery code',
    anonymous: 'Anonymous session',
    username_password: 'Password session',
  };

  const label = sessionLabels[authMethod as keyof typeof sessionLabels];

  if (!label) return null;

  return <div className="text-xs text-chatroom-text-muted/70">{label}</div>;
}

/**
 * Renders authentication provider accounts section.
 */
function _renderThirdPartyAccounts(
  _user: { google?: { email?: string } },
  _showDisconnectConfirmation: (providerId: string, providerName: string) => void,
  handleGoogleConnect: () => Promise<void>,
  isConnectingGoogle: boolean,
  googleConnectError: string | null,
  googleAuthAvailable: boolean,
  googleProvider: {
    id: string;
    name: string;
    icon: React.ReactNode;
    isConnected: boolean;
    connectedEmail?: string;
  },
  handleDisconnectClick: () => void
) {
  // Only show Google row if available or already connected
  const showGoogleRow = googleAuthAvailable || googleProvider.isConnected;

  if (!showGoogleRow) {
    // No third-party providers to show
    return null;
  }

  return (
    <div className="border-t pt-4">
      <h3 className="text-sm font-medium text-chatroom-text-primary mb-3">Connected Accounts</h3>
      <div className="space-y-3">
        {showGoogleRow && (
          <div className="flex items-center justify-between py-2">
            <div className="flex items-center gap-2">
              {googleProvider.icon}
              <span className="text-sm font-medium">{googleProvider.name}</span>
            </div>
            <div className="flex items-center gap-3">
              {googleProvider.isConnected ? (
                <DropdownMenu>
                  <DropdownMenuTrigger className="flex items-center gap-2 text-xs text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer">
                    <div className="w-2 h-2 bg-chatroom-status-success rounded-none" />
                    <span>
                      Connected
                      {googleProvider.connectedEmail && (
                        <span className="ml-1">({googleProvider.connectedEmail})</span>
                      )}
                    </span>
                    <ChevronDown className="h-3 w-3" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={handleDisconnectClick}
                      className="text-chatroom-status-error focus:text-chatroom-status-error cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                      Disconnect
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <ConnectButton
                  onClick={handleGoogleConnect}
                  isLoading={isConnectingGoogle}
                  isDisabled={!googleAuthAvailable}
                  variant="outline"
                  className="text-xs h-auto px-3 py-1"
                />
              )}
            </div>
          </div>
        )}
        {googleConnectError && (
          <p role="alert" className="text-xs text-chatroom-status-error">
            {googleConnectError}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Renders user type specific information.
 */
function _renderUserTypeSpecificInfo(user: { type: string }) {
  if (user.type === 'anonymous') {
    return (
      <div className="text-sm text-chatroom-text-muted bg-chatroom-bg-tertiary/30 rounded-none p-3">
        <p>Personalize your account by updating your display name above.</p>
      </div>
    );
  }

  return null;
}

/**
 * Renders the edit form for updating the display name.
 */
function _renderEditForm(
  name: string,
  error: string | null,
  isLoading: boolean,
  handleNameChange: (e: React.ChangeEvent<HTMLInputElement>) => void,
  handleSubmit: (e: React.FormEvent) => void,
  handleCancel: () => void
) {
  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="name" className="block text-sm font-medium">
          Display Name
        </label>
        <Input
          type="text"
          id="name"
          value={name}
          onChange={handleNameChange}
          className={`mt-1 block w-full border ${
            error ? 'border-chatroom-status-error' : 'border-chatroom-border'
          } rounded-none`}
          placeholder="Enter your display name"
          disabled={isLoading}
        />
        {error && (
          <p role="alert" className="mt-1 text-sm text-chatroom-status-error">
            {error}
          </p>
        )}
        {_renderFormHelperText()}
      </div>

      <div className="flex space-x-2 justify-end">
        <Button type="button" variant="ghost" onClick={handleCancel} disabled={isLoading}>
          Cancel
        </Button>
        <Button type="submit" disabled={isLoading}>
          {isLoading ? 'Saving...' : 'Save Name'}
        </Button>
      </div>
    </form>
  );
}

/**
 * Renders helper text for the name input field.
 */
function _renderFormHelperText() {
  return (
    <p className="mt-1 text-sm text-chatroom-text-muted">
      Your name must be between 3 and 30 characters.
    </p>
  );
}

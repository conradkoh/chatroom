'use client';

import {
  Check,
  Info,
  LinkIcon,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  UserIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePresentationContext } from './presentation-container';
import { Button, buttonVariants } from '../../components/ui/button';

import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { cn } from '@/lib/utils';

const useClientSideFeatures = () => {
  const [isMounted] = useState(() => typeof window !== 'undefined');

  return {
    isMounted,
    isClient: typeof window !== 'undefined',
  };
};

/**
 * PresentationControls Component
 *
 * Provides UI controls for presentation navigation and synchronization features.
 * Handles different user roles (presenter, viewer, solo mode) and their interactions.
 */
export function PresentationControls() {
  // Get all presentation state and methods from context
  const {
    currentSlide,
    totalSlides,
    previousSlide,
    nextSlide,
    isFullScreen,
    controlsVisible,
    toggleFullScreen,
    isPresenter, // Whether current user is the active presenter
    isPresentationActive, // Whether any presentation is active
    isSoloMode, // Whether viewer is navigating independently
    startPresenting,
    stopPresenting,
    followPresenter,
  } = usePresentationContext();

  // For safe client-side feature detection
  const { isMounted, isClient } = useClientSideFeatures();

  // Local state for the info dialog
  const [showSyncInfo, setShowSyncInfo] = useState(false);
  const infoButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Using classNames for responsive positioning instead of explicit coordinates
  const [dialogPosition, setDialogPosition] = useState<'center' | 'default'>('default');

  // Close the info dialog
  const handleCloseModal = useCallback(() => {
    setShowSyncInfo(false);
  }, []);

  const [prevShowSyncInfo, setPrevShowSyncInfo] = useState(showSyncInfo);
  if (prevShowSyncInfo !== showSyncInfo) {
    setPrevShowSyncInfo(showSyncInfo);
    if (showSyncInfo && isMounted && isClient) {
      setDialogPosition(window.innerWidth < 640 ? 'center' : 'default');
    }
  }

  useEffect(() => {
    if (!showSyncInfo || !isMounted || !isClient) return;

    const updateDialogPosition = () => {
      setDialogPosition(window.innerWidth < 640 ? 'center' : 'default');
    };

    window.addEventListener('resize', updateDialogPosition);
    return () => window.removeEventListener('resize', updateDialogPosition);
  }, [showSyncInfo, isMounted, isClient]);

  // Handle Escape key to close the info dialog
  useEffect(() => {
    if (!isClient || !showSyncInfo) return;

    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseModal();
      }
    };

    window.addEventListener('keydown', handleEscapeKey);
    return () => window.removeEventListener('keydown', handleEscapeKey);
  }, [showSyncInfo, handleCloseModal, isClient]);

  // Handle key down events within the dialog
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      handleCloseModal();
    }
  };

  /**
   * Handle sync button click based on current state
   *
   * Different behaviors based on:
   * 1. User's role (presenter/viewer)
   * 2. Whether a presentation is active
   * 3. Whether viewer is in solo mode
   */
  const handleSyncButtonClick = useCallback(() => {
    // If user is presenter, stop presenting
    if (isPresenter) {
      stopPresenting();
    }
    // If there's an active presentation and user is not presenter
    else if (isPresentationActive) {
      if (isSoloMode) {
        // If in solo mode, return to following presenter
        followPresenter();
      } else {
        // If following presenter, advance to next slide
        nextSlide();
      }
    }
    // If no active presentation, start presenting
    else {
      startPresenting();
    }
  }, [
    isPresenter,
    stopPresenting,
    isPresentationActive,
    isSoloMode,
    followPresenter,
    nextSlide,
    startPresenting,
  ]);

  /**
   * Determine the sync button's appearance and tooltip based on current state
   * Returns variant, icon, and tooltip text for the button
   */
  const getSyncButtonState = useCallback(() => {
    // User is presenter - show option to stop presenting
    if (isPresenter) {
      return {
        variant: 'default' as const,
        icon: <MonitorSmartphone className="h-4 w-4 text-chatroom-bg-primary" />,
        tooltip: 'Stop Presenting',
      };
    }

    // There's an active presentation
    if (isPresentationActive) {
      // User is in solo mode - show option to return to presenter
      if (isSoloMode) {
        return {
          variant: 'outline' as const,
          icon: <MonitorSmartphone className="h-4 w-4" />,
          tooltip: 'Return to Presenter',
        };
      }

      // User is following presenter - show status
      return {
        variant: 'secondary' as const,
        icon: <MonitorSmartphone className="h-4 w-4" />,
        tooltip: 'Following Presenter',
      };
    }

    // No active presentation - show option to start presenting
    return {
      variant: 'ghost' as const,
      icon: <MonitorSmartphone className="h-4 w-4" />,
      tooltip: 'Start Presenting',
    };
  }, [isPresenter, isPresentationActive, isSoloMode]);

  const syncButtonState = getSyncButtonState();

  return (
    <>
      {/* Main Controls - Fixed bar at bottom of screen */}
      <div
        className={cn(
          'fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 gap-3 transition-opacity duration-300 bg-chatroom-bg-primary/80 text-chatroom-text-primary backdrop-blur-sm px-4 py-2 rounded-none shadow-md border border-chatroom-border',
          // Hide controls in fullscreen mode when not interacting
          isFullScreen && !controlsVisible && 'opacity-0'
        )}
      >
        {/* Role Badge */}
        <Badge
          variant={isPresenter ? 'default' : isSoloMode ? 'outline' : 'secondary'}
          className="flex items-center gap-1 h-8"
        >
          <UserIcon className="h-3 w-3" />
          {isPresenter ? 'Presenting' : isSoloMode ? 'Solo Mode' : 'Viewer'}
        </Badge>

        {/* Slide Navigation Controls */}
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={previousSlide}>
            ←
          </Button>
          <div className="min-w-12 text-center">
            {currentSlide} / {totalSlides}
          </div>
          <Button variant="ghost" size="icon" onClick={nextSlide}>
            →
          </Button>
        </div>

        <div className="h-6 w-px bg-chatroom-border" />

        {/* Additional Controls (Fullscreen, Sync, Info) */}
        <div className="flex items-center gap-2">
          {/* Fullscreen Toggle - Hidden on mobile with CSS */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger
                className={cn(
                  buttonVariants({ variant: 'ghost', size: 'icon' }),
                  'hidden sm:flex h-8 w-8'
                )}
                onClick={toggleFullScreen}
              >
                {isFullScreen ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </TooltipTrigger>
              <TooltipContent>
                <p>{isFullScreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>

          {/* Sync Control Button - Changes based on current state */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger
                className={cn(
                  buttonVariants({ variant: syncButtonState.variant, size: 'icon' }),
                  'h-8 w-8'
                )}
                onClick={handleSyncButtonClick}
              >
                {syncButtonState.icon}
              </TooltipTrigger>
              <TooltipContent>
                <p>{syncButtonState.tooltip}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>

          {/* Info Button - Shows detailed controls and status */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger
                className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'h-8 w-8')}
                onClick={() => setShowSyncInfo(true)}
                ref={infoButtonRef}
              >
                <Info className="h-4 w-4" />
              </TooltipTrigger>
              <TooltipContent>
                <p>Presentation Info</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>

      {/* Info Dialog - Shown when info button is clicked */}
      {showSyncInfo && isMounted && (
        <div
          className="fixed inset-0 z-50 bg-black/30"
          onClick={handleCloseModal}
          onKeyDown={handleKeyDown}
          aria-hidden="true"
        >
          <dialog
            ref={dialogRef}
            open
            className={cn(
              'bg-chatroom-bg-surface shadow-lg rounded-none p-4 w-80 max-w-[calc(100vw-40px)]',
              // Apply different classes based on screen size
              dialogPosition === 'center'
                ? 'fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2' // Centered on mobile
                : 'absolute z-50 max-h-[80vh] overflow-y-auto' // Default positioning near button on desktop
            )}
            style={{
              margin: 0,
              // Only apply specific positioning for desktop mode
              ...(dialogPosition === 'default' &&
                infoButtonRef.current && {
                  top: `${Math.max(20, infoButtonRef.current.getBoundingClientRect().top - 430)}px`,
                  left: `${Math.max(20, infoButtonRef.current.getBoundingClientRect().left - 160)}px`,
                }),
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {/* Dialog Header */}
            <div className="flex justify-between items-center mb-3">
              <h2 className="text-lg font-semibold">Presentation Controls</h2>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={handleCloseModal}>
                ✕
              </Button>
            </div>

            <div className="space-y-3">
              {/* Keyboard Shortcuts Section */}
              <section>
                <h3 className="text-sm font-medium">Keyboard Shortcuts</h3>
                <ul className="text-xs mt-1 space-y-1">
                  <li className="flex justify-between">
                    <span className="font-mono">←/→</span>
                    <span>Navigate slides</span>
                  </li>
                  <li className="flex justify-between">
                    <span className="font-mono">Space</span>
                    <span>Next slide</span>
                  </li>
                  <li className="flex justify-between">
                    <span className="font-mono">F</span>
                    <span>Toggle fullscreen</span>
                  </li>
                  <li className="flex justify-between">
                    <span className="font-mono">Esc</span>
                    <span>Close this dialog</span>
                  </li>
                </ul>
              </section>

              <div className="h-px w-full bg-chatroom-border" />

              {/* Sync Status Section */}
              <section>
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium">Sync Status</h3>
                  <span className="text-xs font-medium text-chatroom-status-success">
                    Connected
                  </span>
                </div>

                {/* Sync Controls - Only shown when sync is enabled */}

                {/* Role Display */}
                <div className="flex items-center justify-between mt-2">
                  <span className="text-xs text-chatroom-text-muted">Role:</span>
                  <span className="text-xs font-medium">
                    {isPresenter ? 'Presenter' : isSoloMode ? 'Solo Viewer' : 'Viewer'}
                  </span>
                </div>

                {/* Status Message - Different based on user role */}
                <p className="text-xs text-chatroom-text-muted mt-1">
                  {isPresenter
                    ? 'You are controlling the presentation for all viewers.'
                    : isPresentationActive
                      ? isSoloMode
                        ? 'You are viewing independently. Click "Return to Presenter" to follow again.'
                        : "You are following the presenter's slides."
                      : 'No active presentation. Click "Start Presenting" to begin.'}
                </p>

                {/* Button: Return to presenter - For viewers in solo mode */}
                {isPresentationActive && !isPresenter && isSoloMode && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={followPresenter}
                    className="flex items-center gap-1 text-xs w-full mt-2 h-8"
                  >
                    <MonitorSmartphone className="h-3 w-3" />
                    Return to presenter
                  </Button>
                )}

                {/* Button: Become presenter - For viewers following presenter */}
                {isPresentationActive && !isPresenter && !isSoloMode && (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={startPresenting}
                    className="flex items-center gap-1 text-xs w-full mt-2 h-8"
                  >
                    <MonitorSmartphone className="h-3 w-3" />
                    Become presenter
                  </Button>
                )}

                {/* Button: Start presenting - When no presentation is active */}
                {!isPresenter && !isPresentationActive && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={startPresenting}
                    className="flex items-center gap-1 text-xs w-full mt-2 h-8"
                  >
                    <MonitorSmartphone className="h-3 w-3" />
                    Start presenting
                  </Button>
                )}

                {/* Button: Stop presenting - For current presenter */}
                {isPresenter && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={stopPresenting}
                    className="flex items-center gap-1 text-xs w-full mt-2 h-8"
                  >
                    <MonitorSmartphone className="h-3 w-3" />
                    Stop presenting
                  </Button>
                )}

                <ShareLinkButton currentSlide={currentSlide} isClient={isClient} />
              </section>
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}

const SHARE_LINK_KEY = 'share';

/**
 * Copy-link control inside the presentation info dialog. Owns its copy feedback,
 * so a failure message clears when the dialog closes (this component unmounts with it).
 */
function ShareLinkButton({ currentSlide, isClient }: { currentSlide: number; isClient: boolean }) {
  const { copiedKey, failedKey, copy } = useCopyToClipboard();

  const copyShareableLink = () => {
    if (!isClient) return;

    // Create URL with current slide
    const url = new URL(window.location.href);
    url.searchParams.set('slide', currentSlide.toString());
    void copy(url.toString(), SHARE_LINK_KEY);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={copyShareableLink}
        className="flex items-center gap-1 text-xs w-full mt-2 h-8"
      >
        {copiedKey === SHARE_LINK_KEY ? (
          <Check className="h-3 w-3" />
        ) : (
          <LinkIcon className="h-3 w-3" />
        )}
        {copiedKey === SHARE_LINK_KEY ? 'Link copied' : 'Copy shareable link'}
      </Button>
      {failedKey === SHARE_LINK_KEY && (
        <p role="alert" className="mt-1 text-xs text-chatroom-status-error">
          Failed to copy. Please copy the URL manually from your address bar
        </p>
      )}
    </>
  );
}

'use client';

import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, memo, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import {
  isTopOverlayDismiss,
  popOverlayDismiss,
  pushOverlayDismiss,
} from '@/modules/chatroom/components/shared/overlayDismissStack';
import { Z_FLOATING, Z_MODAL } from '@/modules/chatroom/components/shared/overlayLayers';
import {
  OverlayPortalContainerProvider,
  useOverlayPortalContainer,
} from '@/modules/chatroom/components/shared/overlayPortalContainer';

// Reference-counted body scroll lock for nested/stacked modals.
let scrollLockCount = 0;
let savedBodyOverflow: string | null = null;

// ─── Composition Sub-Components ─────────────────────────────────────────

/**
 * Header bar for the fixed modal.
 * Container for title, actions, and close button.
 *
 * ```tsx
 * <FixedModalHeader onClose={onClose}>
 *   <FixedModalTitle>Settings</FixedModalTitle>
 * </FixedModalHeader>
 * ```
 */
function FixedModalHeader({
  className,
  children,
  onClose,
  closeDisabled,
  ...props
}: React.ComponentProps<'div'> & {
  /** Called when the close button is clicked. If omitted, no close button is shown. */
  onClose?: () => void;
  /** Disables the close button without removing it, so the header keeps its geometry. */
  closeDisabled?: boolean;
}) {
  return (
    <div
      data-slot="fixed-modal-header"
      className={cn(
        'flex items-center justify-between px-4 py-3 border-b-2 border-chatroom-border-strong bg-chatroom-bg-surface flex-shrink-0',
        className
      )}
      {...props}
    >
      <div className="flex-1 min-w-0 min-h-8 flex items-center">{children}</div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          disabled={closeDisabled}
          aria-label="Close"
          className="w-8 h-8 flex items-center justify-center text-chatroom-text-muted hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover transition-colors flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <X size={18} aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * Title text for the fixed modal header.
 * Renders as an `<h2>` with consistent chatroom styling.
 *
 * ```tsx
 * <FixedModalHeader onClose={onClose}>
 *   <FixedModalTitle>All Agents (3)</FixedModalTitle>
 * </FixedModalHeader>
 * ```
 */
function FixedModalTitle({ className, ...props }: React.ComponentProps<'h2'>) {
  return (
    <h2
      data-slot="fixed-modal-title"
      className={cn(
        'text-sm font-bold uppercase tracking-wider text-chatroom-text-primary',
        className
      )}
      {...props}
    />
  );
}

/**
 * Content column for the fixed modal.
 * Wraps header + body in a vertical flex container. Required when using
 * `FixedModalHeader` and `FixedModalBody` as the root uses `flex` (row).
 *
 * ```tsx
 * <FixedModal>
 *   <FixedModalContent>
 *     <FixedModalHeader onClose={onClose}>
 *       <FixedModalTitle>Title</FixedModalTitle>
 *     </FixedModalHeader>
 *     <FixedModalBody>Content</FixedModalBody>
 *   </FixedModalContent>
 * </FixedModal>
 * ```
 */
function FixedModalContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="fixed-modal-content"
      className={cn('flex-1 flex flex-col min-w-0 min-h-0', className)}
      {...props}
    />
  );
}

/**
 * Scrollable body area for the fixed modal.
 * Content that overflows will scroll vertically.
 *
 * ```tsx
 * <FixedModalBody>
 *   <div className="p-6">Long content here...</div>
 * </FixedModalBody>
 * ```
 */
function FixedModalBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="fixed-modal-body"
      className={cn('flex-1 overflow-y-auto min-h-0', className)}
      {...props}
    />
  );
}

/**
 * Optional sidebar for the fixed modal (e.g. navigation tabs).
 * Renders as a flex-shrink-0 column on the left side of the modal.
 *
 * ```tsx
 * <FixedModalSidebar className="w-48">
 *   <nav>...</nav>
 * </FixedModalSidebar>
 * ```
 */
function FixedModalSidebar({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="fixed-modal-sidebar"
      className={cn(
        'flex-shrink-0 bg-chatroom-bg-surface border-r-2 border-chatroom-border-strong flex flex-col',
        className
      )}
      {...props}
    />
  );
}

// ─── Root Component ─────────────────────────────────────────────────────

interface FixedModalProps {
  /** Whether the modal is open */
  isOpen: boolean;
  /** Called when the modal should close (backdrop click, escape key) */
  onClose: () => void;
  /** Modal content — compose with FixedModalHeader, FixedModalBody, FixedModalSidebar */
  children: React.ReactNode;
  /**
   * Maximum width class for the modal.
   * @default "max-w-lg"
   */
  maxWidth?: string;
  /** Additional className for the modal panel */
  className?: string;
  /**
   * When false, clicking the backdrop does not call `onClose` (escape still does).
   * @default true
   */
  closeOnBackdrop?: boolean;
}

/**
 * A fixed-size modal with composition-based sub-components.
 *
 * Follows the ShadCN/MUI composition pattern — compose the modal layout
 * using `FixedModalHeader`, `FixedModalBody`, and `FixedModalSidebar`.
 *
 * Features:
 * - Fixed height: 70vh on desktop, full screen on mobile
 * - Scrollable content area (via FixedModalBody)
 * - Backdrop click and Escape key to close (backdrop optional via `closeOnBackdrop`)
 * - Body scroll lock while open
 *
 * ### Simple modal (header + scrollable content):
 * ```tsx
 * <FixedModal isOpen={isOpen} onClose={onClose}>
 *   <FixedModalContent>
 *     <FixedModalHeader onClose={onClose}>
 *       <FixedModalTitle>Title</FixedModalTitle>
 *     </FixedModalHeader>
 *     <FixedModalBody>
 *       <div className="p-4">Content here</div>
 *     </FixedModalBody>
 *   </FixedModalContent>
 * </FixedModal>
 * ```
 *
 * ### Modal with sidebar:
 * ```tsx
 * <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-5xl">
 *   <FixedModalSidebar className="w-48">
 *     <nav>...</nav>
 *   </FixedModalSidebar>
 *   <FixedModalContent>
 *     <FixedModalHeader onClose={onClose}>
 *       <FixedModalTitle>Tab Title</FixedModalTitle>
 *     </FixedModalHeader>
 *     <FixedModalBody>
 *       <div className="p-6">Tab content</div>
 *     </FixedModalBody>
 *   </FixedModalContent>
 * </FixedModal>
 * ```
 */
const FixedModal = memo(function FixedModal({
  isOpen,
  onClose,
  children,
  maxWidth = 'max-w-lg',
  className,
  closeOnBackdrop = true,
}: FixedModalProps) {
  // Stable ref for onClose so effects don't re-register when callback identity changes
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Stable handler wrapper — delegates to latest onCloseRef.current
  const dismissHandler = useCallback(() => onCloseRef.current(), []);

  // Portal host ref — dedicated overflow-visible node for nested overlays (Drawer/Popover)
  // to portal into this modal's FocusScope rather than document.body.
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const parentPortalContainer = useOverlayPortalContainer();
  const isNested = parentPortalContainer != null;
  const modalZ = isNested ? Z_FLOATING : Z_MODAL;

  // Lock body scroll when modal is open (reference-counted for stacked modals)
  useEffect(() => {
    if (!isOpen) return;

    if (scrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    scrollLockCount++;

    return () => {
      scrollLockCount = Math.max(0, scrollLockCount - 1);
      if (scrollLockCount === 0 && savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow;
        savedBodyOverflow = null;
      }
    };
  }, [isOpen]);

  // Register dismiss handler before portaled menu useEffects run (child effects follow parent layout).
  useLayoutEffect(() => {
    if (!isOpen) return;
    pushOverlayDismiss(dismissHandler);
    return () => popOverlayDismiss(dismissHandler);
  }, [isOpen, dismissHandler]);

  // Intercept Escape so the dismiss stack can defer close when a portaled menu
  // is open above this modal (preventDefault + stopPropagation keeps it open).
  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    if (!isTopOverlayDismiss(dismissHandler)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  if (typeof document === 'undefined') return null;

  return (
    <DialogPrimitive.Root
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCloseRef.current();
      }}
      // trap-focus keeps Base UI's focus trapping without its native scroll
      // lock — the reference-counted lock below remains the sole scroll manager.
      modal="trap-focus"
      disablePointerDismissal={!closeOnBackdrop}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cn(
            modalZ,
            'fixed inset-0 flex items-center justify-center bg-black/50 p-0 sm:p-4',
            'data-open:animate-in data-closed:animate-out',
            'data-closed:fade-out-0 data-open:fade-in-0'
          )}
        />
        <DialogPrimitive.Popup
          className={cn(
            'chatroom-root',
            modalZ,
            'fixed left-1/2 top-1/2 flex w-full -translate-x-1/2 -translate-y-1/2',
            'bg-chatroom-bg-primary border-0 sm:border-2 border-chatroom-border-strong overflow-visible',
            'h-full sm:h-[70vh]',
            'outline-none focus:outline-none focus-visible:outline-none',
            maxWidth,
            className
          )}
          onKeyDown={handleKeyDown}
        >
          <div
            ref={setPortalHost}
            data-slot="chatroom-dialog-portal-host"
            className="pointer-events-none fixed inset-0 overflow-visible z-[60]"
          />
          <OverlayPortalContainerProvider container={portalHost}>
            {children}
          </OverlayPortalContainerProvider>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
});

export {
  FixedModal,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
  FixedModalBody,
  FixedModalSidebar,
};

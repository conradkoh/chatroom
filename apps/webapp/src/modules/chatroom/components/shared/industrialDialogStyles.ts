/**
 * Canonical industrial surface tokens for chatroom modals, alerts, and inputs.
 * See docs/application/design/theme.md — sharp corners, 2px borders, chatroom palette.
 */

import { Z_CONFIRMATION, Z_FLOATING } from './overlayLayers';

const chatroomIndustrialBorderClassName = 'border-2 border-chatroom-border-strong';

export const chatroomIndustrialPanelBorderClassName = 'border-2 border-chatroom-border';

export const chatroomIndustrialSurfaceClassName =
  'bg-chatroom-bg-primary text-chatroom-text-primary';

const chatroomIndustrialOverlayAnimationClassName =
  'data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 fixed inset-0';

const chatroomIndustrialModalContentAnimationClassName = [
  'data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95',
  'fixed top-[50%] left-[50%] grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 p-6 shadow-lg duration-200 sm:max-w-lg',
] as const;

/** Base overlay for standalone chatroom dialogs (page-level). */
export const chatroomIndustrialOverlayClassName = `${chatroomIndustrialOverlayAnimationClassName} z-50 bg-black/60`;

export const chatroomIndustrialModalContentClassName = [
  ...chatroomIndustrialModalContentAnimationClassName,
  'z-50',
  'rounded-none',
  chatroomIndustrialBorderClassName,
  chatroomIndustrialSurfaceClassName,
] as const;

/** Floating overlay for nested dialogs opened above an existing modal. */
export const chatroomIndustrialFloatingOverlayClassName = `${chatroomIndustrialOverlayAnimationClassName} ${Z_FLOATING} bg-black/60`;

/** Floating content for nested dialogs — z-[100] above base modal z-50. */
export const chatroomIndustrialFloatingModalContentClassName = [
  ...chatroomIndustrialModalContentAnimationClassName,
  Z_FLOATING,
  'rounded-none',
  chatroomIndustrialBorderClassName,
  chatroomIndustrialSurfaceClassName,
] as const;

/** One 0.625rem (10px at 100%) label recipe — `--text-label` in globals.css. */
export const chatroomLabelClassName = 'text-label font-bold uppercase tracking-wider';

/** One section-header recipe — `text-sm` (0.875rem; 14px at 100%). One tier above the label. */
export const chatroomSectionHeaderClassName = 'text-sm font-bold uppercase tracking-wider';

export const chatroomIndustrialDialogTitleClassName =
  'text-lg font-bold uppercase tracking-wider text-chatroom-text-primary';

export const chatroomIndustrialDialogDescriptionClassName = 'text-sm text-chatroom-text-secondary';

export const chatroomIndustrialDialogFooterClassName =
  'flex flex-col-reverse gap-2 border-t border-chatroom-border pt-4 sm:flex-row sm:justify-end';

/** One focus rule for chatroom controls: 2px status-info outline at 2px offset. */
export const chatroomFocusOutlineClassName =
  'focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-chatroom-status-info';

export const chatroomIndustrialButtonPrimaryClassName = `inline-flex h-9 items-center justify-center px-4 text-sm font-bold rounded-none bg-chatroom-accent text-chatroom-bg-primary hover:bg-chatroom-accent/90 border-0 transition-opacity ${chatroomFocusOutlineClassName}`;

export const chatroomIndustrialButtonSecondaryClassName = `inline-flex h-9 items-center justify-center px-4 text-sm font-bold rounded-none bg-chatroom-bg-tertiary border border-chatroom-border text-chatroom-text-secondary hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary transition-opacity ${chatroomFocusOutlineClassName}`;

export const chatroomIndustrialButtonDestructiveClassName = `inline-flex h-9 items-center justify-center px-4 text-sm font-bold rounded-none bg-chatroom-status-error text-white hover:bg-chatroom-status-error/90 border-0 transition-opacity ${chatroomFocusOutlineClassName}`;

export const chatroomIndustrialInputClassName =
  'bg-chatroom-bg-secondary border border-chatroom-border text-chatroom-text-primary placeholder:text-chatroom-text-muted rounded-none outline-none focus-visible:ring-0 focus-visible:border-chatroom-border-strong';

export const chatroomIndustrialInputErrorClassName = 'border-chatroom-status-error';

/** Opaque surface for Radix-portaled menus (dropdown, select, popover). Never use bg-chatroom-bg-surface here. */
export const chatroomPortaledMenuSurfaceClassName =
  'bg-chatroom-bg-primary text-chatroom-text-primary border border-chatroom-border rounded-none shadow-md';

/**
 * Base classes for portaled menu panels — z-50 (elevate via portal host z-[60] inside modals).
 */
export const chatroomPortaledMenuFloatingClassName = `z-50 pointer-events-auto outline-none ${chatroomPortaledMenuSurfaceClassName}`;

/** Confirmation overlay — above floating menus and nested modals. Opts back in to pointer events because it may be portaled into a pointer-events-none host. */
export const chatroomIndustrialConfirmationOverlayClassName = `${chatroomIndustrialOverlayAnimationClassName} ${Z_CONFIRMATION} pointer-events-auto bg-black/60`;

export const chatroomIndustrialConfirmationModalContentClassName = [
  ...chatroomIndustrialModalContentAnimationClassName,
  Z_CONFIRMATION,
  'pointer-events-auto',
  'rounded-none',
  chatroomIndustrialBorderClassName,
  chatroomIndustrialSurfaceClassName,
] as const;

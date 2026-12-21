'use client';

import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';

/**
 * Shared selection, context-menu, and keyboard behaviour for read-only rich text.
 *
 * Links mark themselves with `data-rich-text-link`. Workspace links also carry the
 * resolved copy target in `data-rich-text-link-target`; anchors fall back to their
 * absolute `href`. A right-click that expands a link stores the selected range so a
 * later Copy (context menu or Cmd/Ctrl+C) writes the full link target instead of the
 * visible label.
 */

const LINK_SELECTOR = '[data-rich-text-link]';
const LINK_TARGET_ATTR = 'data-rich-text-link-target';
const DRAG_SELECTION_THRESHOLD_PX = 4;

interface DragState {
  startX: number;
  startY: number;
  moved: boolean;
  target: EventTarget | null;
}

const dragState: DragState = { startX: 0, startY: 0, moved: false, target: null };

interface ExpandedLinkSelection {
  target: string;
  range: Range;
}

let expandedLinkSelection: ExpandedLinkSelection | null = null;
let trackingInstalled = false;
let copyListenerInstalled = false;

function rawSelection(): Selection | null {
  if (typeof window === 'undefined') return null;
  return window.getSelection();
}

/** Returns the selection only when its range still belongs to the live document. */
function getActiveSelection(): Selection | null {
  const selection = rawSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (range.startContainer && !range.startContainer.isConnected) return null;
  return selection;
}

function installDocumentTracking(): void {
  if (trackingInstalled || typeof window === 'undefined') return;
  trackingInstalled = true;

  const handlePointerDown = (event: Event) => {
    expandedLinkSelection = null;
    const mouse = event as MouseEvent;
    if (mouse.button !== 0) {
      dragState.target = null;
      dragState.moved = false;
      return;
    }
    dragState.startX = mouse.clientX;
    dragState.startY = mouse.clientY;
    dragState.moved = false;
    dragState.target = event.target;
  };

  const handlePointerMove = (event: Event) => {
    if (!dragState.target) return;
    const mouse = event as MouseEvent;
    if (
      Math.hypot(mouse.clientX - dragState.startX, mouse.clientY - dragState.startY) >
      DRAG_SELECTION_THRESHOLD_PX
    ) {
      dragState.moved = true;
    }
  };

  const clearExpanded = () => {
    expandedLinkSelection = null;
  };

  window.addEventListener('pointerdown', handlePointerDown, true);
  window.addEventListener('mousedown', handlePointerDown, true);
  window.addEventListener('pointermove', handlePointerMove, true);
  window.addEventListener('mousemove', handlePointerMove, true);
  window.addEventListener('contextmenu', clearExpanded, true);
}

if (typeof window !== 'undefined') {
  installDocumentTracking();
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select')) return true;
  const editableHolder = target.closest('[contenteditable]');
  if (editableHolder && editableHolder.getAttribute('contenteditable') !== 'false') {
    return true;
  }
  return (target as HTMLElement).isContentEditable === true;
}

/** Resolves the copy target for a link element per the read-only rich-text rules. */
export function getElementLinkTarget(element: Element): string {
  const stored = element.getAttribute(LINK_TARGET_ATTR);
  if (stored) return stored;
  if (typeof HTMLAnchorElement !== 'undefined' && element instanceof HTMLAnchorElement) {
    const href = element.getAttribute('href');
    if (href) {
      try {
        return new URL(href, document.baseURI).href;
      } catch {
        return href;
      }
    }
  }
  return (element.textContent ?? '').trim();
}

export function hasNonCollapsedSelectionWithin(root: Element | null): boolean {
  if (!root) return false;
  const selection = getActiveSelection();
  if (!selection || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  return (
    root.contains(range.startContainer) ||
    root.contains(range.endContainer) ||
    root.contains(selection.anchorNode) ||
    root.contains(selection.focusNode)
  );
}

function selectionIsWhollyInside(selection: Selection, element: Element): boolean {
  const { anchorNode, focusNode } = selection;
  return (
    anchorNode !== null &&
    focusNode !== null &&
    element.contains(anchorNode) &&
    element.contains(focusNode)
  );
}

function isSameRange(first: Range, second: Range): boolean {
  return (
    first.startContainer === second.startContainer &&
    first.startOffset === second.startOffset &&
    first.endContainer === second.endContainer &&
    first.endOffset === second.endOffset
  );
}

export function selectElementContents(element: Element): void {
  const selection = rawSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

function installCopyListener(): void {
  if (copyListenerInstalled || typeof document === 'undefined') return;
  copyListenerInstalled = true;
  document.addEventListener('copy', (event) => {
    if (!expandedLinkSelection) return;
    const selection = rawSelection();
    if (!selection || selection.rangeCount === 0) return;
    if (!isSameRange(selection.getRangeAt(0), expandedLinkSelection.range)) return;
    const { target } = expandedLinkSelection;
    if (!target) return;
    event.preventDefault();
    (event as ClipboardEvent).clipboardData?.setData('text/plain', target);
  });
}

/**
 * Right-click a link: select the whole link block when the selection is collapsed or
 * wholly inside the link. A selection that crosses other text stays unchanged.
 */
export function selectLinkBlockOnContextMenu(element: Element): void {
  const selection = rawSelection();
  if (!selection) return;
  const hasText = (element.textContent ?? '').trim().length > 0;
  const collapsed = selection.rangeCount === 0 || selection.isCollapsed;
  const whollyInside = !collapsed && selectionIsWhollyInside(selection, element);
  if (!hasText || (!collapsed && !whollyInside)) {
    expandedLinkSelection = null;
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
  expandedLinkSelection = {
    target: getElementLinkTarget(element),
    range: range.cloneRange(),
  };
  installCopyListener();
}

/** Keeps the native context menu open; the handler only updates the selection. */
export function handleRichTextContextMenu(event: ReactMouseEvent<Element>): void {
  selectLinkBlockOnContextMenu(event.currentTarget);
}

export function consumeDragSelectionGesture(currentTarget: Element): boolean {
  const target = dragState.target;
  const moved =
    dragState.moved &&
    target instanceof Node &&
    (currentTarget === target ||
      currentTarget.contains(target) ||
      (target instanceof Element && target.contains(currentTarget)));
  dragState.moved = false;
  dragState.target = null;
  return moved;
}

export function shouldBlockRichTextLinkActivation(event: ReactMouseEvent<Element>): boolean {
  const dragged = consumeDragSelectionGesture(event.currentTarget);
  return dragged || hasNonCollapsedSelectionWithin(event.currentTarget);
}

/** Prevents an anchor activation that ends a drag-selection gesture. */
export function handleAnchorSelectionClickGuard(event: ReactMouseEvent<Element>): void {
  if (shouldBlockRichTextLinkActivation(event)) {
    event.preventDefault();
  }
}

function findFocusedRichTextLink(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest(LINK_SELECTOR);
}

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Region-level keyboard handling: Cmd/Ctrl+C on a focused link copies its target when
 * the selection is collapsed; Cmd/Ctrl+A on the focused body selects the body text.
 */
export function handleRichTextRegionKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
  if (isEditableTarget(event.target)) return;
  const isPlainShortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
  if (!isPlainShortcut) return;
  const key = event.key.toLowerCase();

  if (key === 'c') {
    const selection = getActiveSelection();
    const hasSelection = !!selection && !selection.isCollapsed;
    if (hasSelection) {
      if (
        expandedLinkSelection &&
        isSameRange(selection.getRangeAt(0), expandedLinkSelection.range) &&
        expandedLinkSelection.target
      ) {
        event.preventDefault();
        void writeClipboardText(expandedLinkSelection.target);
      }
      return;
    }
    const link = findFocusedRichTextLink(event.target);
    if (!link) return;
    const target = getElementLinkTarget(link);
    if (!target) return;
    event.preventDefault();
    void writeClipboardText(target);
    return;
  }

  if (key === 'a') {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    selectElementContents(event.currentTarget);
  }
}

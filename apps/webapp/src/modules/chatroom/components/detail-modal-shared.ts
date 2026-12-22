import dynamic from 'next/dynamic';
import type { KeyboardEvent, MouseEvent } from 'react';

import {
  consumeDragSelectionGesture,
  hasNonCollapsedSelectionWithin,
} from '@/components/markdown-editor/richTextInteraction';

export const RichTextEditor = dynamic(
  () =>
    import('./ChatroomModalMarkdownEditor').then((m) => ({
      default: m.ChatroomModalMarkdownEditor,
    })),
  { ssr: false }
);

export function isInteractiveClickTarget(target: EventTarget | null): boolean {
  return !!(target as HTMLElement)?.closest?.('button, a, input, textarea, select, label');
}

/** Shared click/keyboard handlers for detail modal markdown view → edit transitions. */
export function createDetailModalEditSurfaceProps(
  enterEdit: (coords?: { left: number; top: number } | null) => void
) {
  return {
    interactive: true as const,
    onClick: (e: MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const dragged = consumeDragSelectionGesture(e.currentTarget);
      if (dragged || hasNonCollapsedSelectionWithin(e.currentTarget)) return;
      if (isInteractiveClickTarget(e.target)) return;
      enterEdit({ left: e.clientX, top: e.clientY });
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        enterEdit(null);
      }
    },
  };
}

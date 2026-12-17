'use client';

import { Star } from 'lucide-react';
import type { MouseEvent } from 'react';

interface ChatroomFavoriteButtonProps {
  isFavorite?: boolean;
  onClick: (event: MouseEvent) => void;
}

/** Star toggle for a chatroom's favourite flag. The caller decides what the click does. */
export function ChatroomFavoriteButton({ isFavorite, onClick }: ChatroomFavoriteButtonProps) {
  return (
    <button
      onClick={onClick}
      className={`w-7 h-7 flex items-center justify-center transition-all duration-100 ${
        isFavorite
          ? 'text-chatroom-status-warning hover:text-chatroom-status-warning/80'
          : 'text-chatroom-text-muted hover:text-chatroom-status-warning'
      }`}
      title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
    >
      <Star size={14} fill={isFavorite ? 'currentColor' : 'none'} />
    </button>
  );
}

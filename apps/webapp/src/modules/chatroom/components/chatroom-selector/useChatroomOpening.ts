'use client';

import { useCallback, useState } from 'react';

/**
 * Tracks one chatroom tap until the route changes. The listing stays visible for a
 * short time after the tap, so the tapped card or row shows its own opening state.
 */
export function useChatroomOpening(
  onSelect: (chatroomId: string) => void,
  chatroomId: string
): { opening: boolean; handleSelect: () => void } {
  const [opening, setOpening] = useState(false);

  const handleSelect = useCallback(() => {
    setOpening(true);
    onSelect(chatroomId);
  }, [onSelect, chatroomId]);

  return { opening, handleSelect };
}

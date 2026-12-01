'use client';

import { useEffect, useState } from 'react';

/**
 * True when the primary pointer cannot hover (a finger). Defaults to false so
 * SSR and jsdom keep the mouse/keyboard rendering; the effect syncs it after
 * mount, exactly like `useIsMobile`.
 */
export function useIsCoarsePointer(): boolean {
  const [isCoarse, setIsCoarse] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(pointer: coarse)');
    const onChange = () => setIsCoarse(mql.matches);
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-initialize-state -- intentional: matchMedia is unavailable during SSR, so the initial value is false and synced to the real pointer after mount
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isCoarse;
}

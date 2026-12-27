import { useEffect, useState } from 'react';

import { hasActiveSlot, subscribe } from '@/services/popupQueue';

import { hasVisibleBottomOverlay } from './visibleBottomOverlay';

const CHECK_EVERY_MS = 250;

/**
 * The check reads styles and boxes, and the observer hears every change of the
 * page. Run on each of them it recomputed the layout in the middle of whatever
 * the reader had just tapped; run in a task after the next frame it reads what
 * the browser has already computed. It also searches the whole document, so a
 * page that keeps changing gets one check for all the changes of a quarter of
 * a second.
 */
function afterNextFrame(run: () => void): { schedule: () => void; cancel: () => void } {
  let frame = 0;
  let task: ReturnType<typeof setTimeout> | undefined;
  return {
    schedule: () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        task = setTimeout(() => { frame = 0; run(); }, CHECK_EVERY_MS);
      });
    },
    cancel: () => {
      window.cancelAnimationFrame(frame);
      clearTimeout(task);
      frame = 0;
    },
  };
}

/** True while a popup or a bottom overlay would sit where a floating button goes. */
export function useFloatingButtonBlocked(enabled: boolean): boolean {
  // Hidden until the first check: it starts with a page already laid out.
  const [blocked, setBlocked] = useState(true);

  useEffect(() => {
    if (!enabled) return undefined;
    const { schedule: sync, cancel } = afterNextFrame(() => {
      setBlocked(hasActiveSlot() || hasVisibleBottomOverlay());
    });

    sync();
    const unsubscribe = subscribe(sync);
    const observer = typeof MutationObserver !== 'undefined' && document.body
      ? new MutationObserver(sync)
      : null;

    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'class', 'hidden', 'style'],
    });
    window.addEventListener('resize', sync, { passive: true });

    return () => {
      cancel();
      unsubscribe();
      observer?.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [enabled]);

  return blocked;
}

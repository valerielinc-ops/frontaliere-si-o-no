import { useEffect, useRef } from 'react';

// Open windows, most recent last: one press closes only the one on top.
const openWindows: Array<() => void> = [];

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const close = openWindows[openWindows.length - 1];
  if (!close) return;
  event.preventDefault();
  close();
}

/** Escape does what the window's close button does, while it is `open`. */
export function useEscapeToClose(onClose: () => void, open = true): void {
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const close = () => latest.current();
    if (openWindows.length === 0) document.addEventListener('keydown', onKeyDown);
    openWindows.push(close);
    return () => {
      openWindows.splice(openWindows.lastIndexOf(close), 1);
      if (openWindows.length === 0) document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
}

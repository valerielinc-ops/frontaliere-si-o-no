import { useEffect, useState } from 'react';

type IdleWindow = Window & {
  requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Between two steps the browser answers taps; Safari has no idle callback. On a
 * page that is never idle the steps still follow at 200 ms: a list of a thousand
 * rows, 40 at a time, is whole within seconds and not within a minute.
 */
function whenIdle(run: () => void): () => void {
  const idle = window as IdleWindow;
  if (idle.requestIdleCallback && idle.cancelIdleCallback) {
    const handle = idle.requestIdleCallback(run, { timeout: 200 });
    return () => idle.cancelIdleCallback?.(handle);
  }
  const handle = window.setTimeout(run, 50);
  return () => window.clearTimeout(handle);
}

/**
 * How many rows of a long list to draw: `step` at first, then `step` more each
 * time the browser is free, up to the last one. The whole list ends up on the
 * page, for readers and search engines alike, without one long task to draw it.
 * `listKey` identifies the list: another search or order starts over.
 */
export function useGrowingList(total: number, step: number, listKey: string): number {
  const [drawn, setDrawn] = useState({ listKey, count: step });
  const count = Math.min(total, drawn.listKey === listKey ? drawn.count : step);

  useEffect(() => {
    if (count >= total) return undefined;
    return whenIdle(() => setDrawn({ listKey, count: count + step }));
  }, [count, total, step, listKey]);

  return count;
}

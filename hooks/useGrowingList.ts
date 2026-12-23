import { useEffect, useRef, useState } from 'react';

type IdleWindow = Window & {
  requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/** After a tap or a key the page belongs to its answer for this long. */
const QUIET_MS = 500;
/** A reader who never stops tapping still gets the rest of the list. */
const MAX_HOLD_MS = 2000;
const INPUTS = ['pointerdown', 'click', 'keydown'] as const;

/**
 * Runs the next step. Nobody has touched the page yet (a reader still looking,
 * a crawler): at once, in a task of its own, so that a first tap waits for one
 * step at most. After a tap or a key: `QUIET_MS` later, when the browser is
 * idle. Safari has no idle callback: there the quiet time alone decides.
 */
function scheduleStep(run: () => void, lastInput: () => number | null): () => void {
  const idle = window as IdleWindow;
  const since = Date.now();
  let idleHandle: number | undefined;
  let timer: number | undefined;
  const attempt = () => {
    const input = lastInput();
    if (input === null) { run(); return; }
    const wait = Math.min(input + QUIET_MS, since + MAX_HOLD_MS) - Date.now();
    if (wait > 0) timer = window.setTimeout(attempt, wait);
    else if (idle.requestIdleCallback) idleHandle = idle.requestIdleCallback(run, { timeout: 200 });
    else run();
  };
  timer = window.setTimeout(attempt, 0);
  return () => {
    window.clearTimeout(timer);
    if (idleHandle !== undefined) idle.cancelIdleCallback?.(idleHandle);
  };
}

/**
 * How many rows of a long list to draw: `step` at first, then `step` more at a
 * time, up to the last one, never in the middle of a tap. The whole list ends
 * up on the page without one long task to draw it. `listKey` identifies the
 * list: another search or order starts over.
 */
export function useGrowingList(total: number, step: number, listKey: string): number {
  const [drawn, setDrawn] = useState({ listKey, count: step });
  const count = Math.min(total, drawn.listKey === listKey ? drawn.count : step);
  const growing = count < total;
  const lastInput = useRef<number | null>(null);

  useEffect(() => {
    if (!growing) return undefined;
    const note = () => { lastInput.current = Date.now(); };
    for (const type of INPUTS) window.addEventListener(type, note, { capture: true, passive: true });
    return () => { for (const type of INPUTS) window.removeEventListener(type, note, { capture: true }); };
  }, [growing]);

  useEffect(() => {
    if (!growing) return undefined;
    return scheduleStep(() => setDrawn({ listKey, count: count + step }), () => lastInput.current);
  }, [count, growing, step, listKey]);

  return count;
}

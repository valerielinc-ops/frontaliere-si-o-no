/**
 * Nothing unsolicited opens while someone is using the calculator, or right
 * after they asked it for a result. The calculator marks its containers with
 * `data-calculator`; typing, changing a value or pressing a button inside one
 * starts the quiet period.
 */
export const CALCULATOR_QUIET_MS = 30_000;

const ZONE = '[data-calculator]';
let lastUse = 0;

export function noteCalculatorUse(now = Date.now()): void {
  lastUse = now;
}

/** Milliseconds left before something unsolicited may open; 0 when it may. */
export function calculatorQuietRemaining(now = Date.now()): number {
  if (typeof document !== 'undefined') {
    const focused = document.activeElement;
    if (focused?.matches('input, select, textarea') && focused.closest(ZONE)) return CALCULATOR_QUIET_MS;
  }
  return lastUse ? Math.max(0, CALCULATOR_QUIET_MS - (now - lastUse)) : 0;
}

/** Run now, or once the quiet period is over. Returns a cancel function. */
export function runWhenCalculatorIdle(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    const wait = calculatorQuietRemaining();
    if (!wait) run();
    else timer = setTimeout(attempt, wait);
  };
  attempt();
  return () => clearTimeout(timer);
}

if (typeof document !== 'undefined') {
  const note = (event: Event) => {
    if (event.target instanceof Element && event.target.closest(ZONE)) noteCalculatorUse();
  };
  for (const type of ['input', 'change', 'click']) document.addEventListener(type, note, true);
}

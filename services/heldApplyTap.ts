/**
 * A tap on the apply link of the served offer, made while the session check
 * still has to say what applying means for this visitor (the access form, or
 * the application). The link holds the tap; the view that takes over takes it,
 * once, and does what its own command would have done.
 */

/** Past this the link opens the employer by itself again; the held tap still waits for the view. */
export const HELD_APPLY_MAX_MS = 10_000;

let held: HTMLElement | null = null;
let linkWorks = false;
let timer: ReturnType<typeof setTimeout> | undefined;

export function showBusy(link: HTMLElement, busy: boolean): void {
  if (busy) link.setAttribute('aria-busy', 'true');
  else link.removeAttribute('aria-busy');
  link.classList.toggle('animate-pulse', busy);
}

/** `false` when the link opens the employer by itself: that also answers the tap held before. */
export function holdApplyTap(link: HTMLElement): boolean {
  if (linkWorks) {
    dropHeldApplyTap();
    return false;
  }
  if (held) return true;
  held = link;
  showBusy(link, true);
  timer = setTimeout(() => {
    linkWorks = true;
    showBusy(link, false);
  }, HELD_APPLY_MAX_MS);
  return true;
}

/** The visitor has gone elsewhere, or has applied with another command. */
export function dropHeldApplyTap(): void {
  if (held) showBusy(held, false);
  held = null;
  clearTimeout(timer);
}

/** `true` once per held tap, however long the view took. */
export function takeHeldApplyTap(): boolean {
  const taken = held !== null;
  dropHeldApplyTap();
  return taken;
}

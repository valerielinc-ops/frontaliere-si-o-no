/**
 * A tap on the apply link of the served offer, made while the session check
 * still has to say what applying means for this visitor (the access form, or
 * the application). The link holds the tap; the view that takes over takes it,
 * once, and does what its own command would have done.
 */

/** The visitor never waits longer: past this the link opens the employer by itself. */
export const HELD_APPLY_MAX_MS = 10_000;

let held = false;
let gaveUp = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** `false` when the wait is over: the caller lets the link work. */
export function holdApplyTap(link: HTMLElement): boolean {
  if (gaveUp) return false;
  if (held) return true;
  held = true;
  link.setAttribute('aria-busy', 'true');
  link.classList.add('animate-pulse');
  timer = setTimeout(() => {
    held = false;
    gaveUp = true;
    link.removeAttribute('aria-busy');
    link.classList.remove('animate-pulse');
  }, HELD_APPLY_MAX_MS);
  return true;
}

/** `true` once per held tap, and never for a tap given back to the link. */
export function takeHeldApplyTap(): boolean {
  if (!held) return false;
  held = false;
  clearTimeout(timer);
  return true;
}

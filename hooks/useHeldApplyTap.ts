import { useEffect } from 'react';
import { takeHeldApplyTap } from '@/services/heldApplyTap';

interface HeldApplyAnswer {
  /** The view on screen is the one meant for this visitor. */
  decided: boolean;
  hasAccess: boolean;
  /** The apply path (offer, video, employer) is known. */
  applyReady: boolean;
  /** `apply` opens the employer in a new tab instead of answering on the page. */
  opensNewTab: boolean;
  apply: () => void;
}

/**
 * Answers, once, a tap the served apply link held during the session check:
 * without access it brings the access form on screen, with access it applies.
 */
export function useHeldApplyTap({ decided, hasAccess, applyReady, opensNewTab, apply }: HeldApplyAnswer): void {
  useEffect(() => {
    if (!decided || (hasAccess && !applyReady) || !takeHeldApplyTap()) return;
    if (!hasAccess) {
      document.getElementById('job-auth-gate')?.scrollIntoView({ block: 'center' });
      return;
    }
    // A tab opened when the tap is a few seconds old is blocked, and the
    // hand-off would be counted all the same: show the command instead.
    if (!opensNewTab || navigator.userActivation?.isActive) {
      apply();
      return;
    }
    const command = Array.from(document.querySelectorAll<HTMLElement>('.hybrid-ab-cta, [data-apply-command]'))
      .find((button) => button.getClientRects().length > 0);
    command?.scrollIntoView({ block: 'center' });
    command?.focus({ preventScroll: true });
    // What to do is read when the answer is due, not a reason to answer again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decided, hasAccess, applyReady]);
}

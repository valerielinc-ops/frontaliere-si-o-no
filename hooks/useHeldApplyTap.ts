import { useEffect } from 'react';
import { takeHeldApplyTap } from '@/services/heldApplyTap';

interface HeldApplyAnswer {
  /** The view on screen is the one meant for this visitor. */
  decided: boolean;
  hasAccess: boolean;
  /** The apply path (offer, video, employer) is known. */
  applyReady: boolean;
  /** `apply` opens the employer in a new tab instead of answering on the page. */
  opensEmployer: boolean;
  /** `tapExpired`: a new tab would be blocked, the employer needs a fresh click. */
  apply: (tapExpired: boolean) => void;
}

/**
 * Answers, once, a tap the served apply link held during the session check:
 * without access it brings the access form on screen, with access it applies.
 */
export function useHeldApplyTap({ decided, hasAccess, applyReady, opensEmployer, apply }: HeldApplyAnswer): void {
  useEffect(() => {
    if (!decided || (hasAccess && !applyReady) || !takeHeldApplyTap()) return;
    if (!hasAccess) {
      document.getElementById('job-auth-gate')?.scrollIntoView({ block: 'center' });
      return;
    }
    // The browser allows a new tab only for a few seconds after the tap.
    apply(opensEmployer && !navigator.userActivation?.isActive);
    // What to do is read when the answer is due, not a reason to answer again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decided, hasAccess, applyReady]);
}

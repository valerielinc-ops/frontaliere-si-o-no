import { useEffect, useRef } from 'react';
import { dropHeldApplyTap, takeHeldApplyTap } from '@/services/heldApplyTap';

interface HeldApplyAnswer {
  /** Slug of the offer in the URL: the tap belongs to the one it was made on. */
  offerSlug: string | undefined;
  /** The view on screen is the one meant for this visitor. */
  decided: boolean;
  hasAccess: boolean;
  /** The apply path (offer, video, employer) is known. */
  applyReady: boolean;
  apply: () => void;
}

/**
 * Answers, once, a tap the served apply link held during the session check:
 * without access it brings the access form on screen, with access it applies.
 */
export function useHeldApplyTap({ offerSlug, decided, hasAccess, applyReady, apply }: HeldApplyAnswer): void {
  const openedOn = useRef(offerSlug);
  useEffect(() => {
    if (offerSlug !== openedOn.current) dropHeldApplyTap();
  }, [offerSlug]);
  useEffect(() => {
    if (!decided || (hasAccess && !applyReady) || !takeHeldApplyTap()) return;
    if (hasAccess) apply();
    else document.getElementById('job-auth-gate')?.scrollIntoView({ block: 'center' });
    // What to do is read when the answer is due, not a reason to answer again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decided, hasAccess, applyReady]);
}

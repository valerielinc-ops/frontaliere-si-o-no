/**
 * Controls over the static job listing while it owns the page. Scrolling or
 * tapping the listing leaves it where it is: these ask for the job board.
 * Mounted from App.tsx, so they exist only once they can answer.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';

import { useFloatingButtonBlocked } from '@/components/shared/useFloatingButtonBlocked';
import { Analytics } from '@/services/analyticsProxy';
import { useTranslation } from '@/services/i18n';
import { JOB_BOARD_STATIC_CONTENT_SELECTOR } from '@/services/initialPaintBootstrap';
import { asksForMoreThanJobListing } from '@/services/staticFallbackHandoff';

export type JobBoardSnapshotTarget = 'search' | 'results';

interface JobBoardSnapshotActionsProps {
  /** Without a target the reader is taken nowhere: the URL asked. */
  onOpen: (target?: JobBoardSnapshotTarget) => void;
  /** Height the anchored ad takes at the bottom of the screen. */
  clearance: number;
}

const JobBoardSnapshotActions: React.FC<JobBoardSnapshotActionsProps> = ({ onOpen, clearance }) => {
  const { t } = useTranslation();
  const blocked = useFloatingButtonBlocked(true);
  const [moreHost, setMoreHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (asksForMoreThanJobListing(window.location.search)) onOpen();
  }, [onOpen]);

  useEffect(() => {
    const grid = document.querySelector(JOB_BOARD_STATIC_CONTENT_SELECTOR)?.querySelector('[data-listing-grid]');
    // Only below the fold: above the reader it would move what they are reading.
    if (!grid || grid.getBoundingClientRect().bottom <= window.innerHeight) return undefined;
    const host = document.createElement('div');
    grid.after(host);
    setMoreHost(host);
    return () => {
      host.remove();
      setMoreHost(null);
    };
  }, []);

  useEffect(() => {
    const snapshot = document.querySelector<HTMLElement>(JOB_BOARD_STATIC_CONTENT_SELECTOR);
    if (!snapshot) return undefined;
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a');
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (link.classList.contains('jc-link')) {
        // The first step of the application funnel: the app's cards record it, these must too.
        const card = link.closest('article')?.querySelector<HTMLElement>('[data-job-save]');
        const { jobSave: jobId, slug: jobSlug, companyKey: employerKey } = card?.dataset ?? {};
        // A journey keeps the employer of its first step: a page served without the key records none here.
        if (jobSlug && employerKey) {
          Analytics.trackJobApplicationStep({ jobId, jobSlug, employerKey }, 'list_select', { transport_type: 'beacon' });
        }
        return;
      }
      // «See all offers» of the cantons and of Switzerland points at the page itself.
      if (!link.hasAttribute('data-primary-cta')
        || new URL(link.href, window.location.href).pathname !== window.location.pathname) return;
      event.preventDefault();
      onOpen('results');
    };
    snapshot.addEventListener('click', onClick, true);
    return () => snapshot.removeEventListener('click', onClick, true);
  }, [onOpen]);

  return (
    <>
      {!blocked && createPortal(
        <button
          type="button"
          data-job-board-snapshot-open=""
          onClick={() => onOpen('search')}
          style={{ translate: `0 -${clearance}px` }}
          className="fixed right-3 md:right-4 bottom-[4.5rem] md:bottom-6 z-[53] mb-[env(safe-area-inset-bottom,0px)] inline-flex min-h-[48px] items-center gap-2 rounded-full bg-accent px-4 text-sm font-semibold text-on-accent shadow-stripe-md hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
        >
          <Search aria-hidden="true" className="h-5 w-5" />
          {t('jobBoard.snapshot.open')}
        </button>,
        document.body,
      )}
      {moreHost && createPortal(
        <button
          type="button"
          onClick={() => onOpen('results')}
          className="my-4 w-full min-h-[48px] rounded-xl border border-accent-border bg-surface px-4 text-sm font-semibold text-accent hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {t('jobBoard.loadMore')}
        </button>,
        moreHost,
      )}
    </>
  );
};

export default JobBoardSnapshotActions;

/**
 * The static job listing stays where the reader left it: the job board takes
 * its place only from these controls (or a URL that asks for it).
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const trackJobApplicationStep = vi.hoisted(() => vi.fn());
vi.mock('@/services/analyticsProxy', () => ({ Analytics: { trackJobApplicationStep } }));

import JobBoardSnapshotActions from '@/components/community/JobBoardSnapshotActions';
import { mayReleaseJobBoardSnapshotUnasked } from '@/services/staticFallbackHandoff';

const LIST = '/cerca-lavoro-svizzera/';

function mountSnapshot(gridBottom: number): HTMLElement {
  const main = document.createElement('main');
  main.className = 'seo-static-content job-board-static-content';
  main.innerHTML = `
    <a data-primary-cta href="https://frontaliereticino.ch${LIST}">Vedi tutte le offerte</a>
    <a data-primary-cta href="${LIST}offerte-di-oggi/">Offerte di oggi</a>
    <section data-listing-grid>
      <article>
        <a class="jc-link" href="${LIST}addetto-esempio/">Addetto esempio</a>
        <span data-job-save="job-fixture-1" data-slug="addetto-esempio" data-company-key="esempio-logistica"></span>
      </article>
    </section>`;
  document.body.appendChild(main);
  const grid = main.querySelector<HTMLElement>('[data-listing-grid]')!;
  grid.getBoundingClientRect = () => ({ bottom: gridBottom }) as DOMRect;
  return main;
}

/** Whether the component took the click over; the navigation itself is cancelled for jsdom. */
function click(element: Element, init: MouseEventInit = {}): boolean {
  let taken = false;
  const stop = (event: Event) => {
    taken = event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener('click', stop);
  fireEvent.click(element, init);
  document.removeEventListener('click', stop);
  return taken;
}

const fab = () => document.querySelector<HTMLButtonElement>('[data-job-board-snapshot-open]');

beforeEach(() => {
  window.history.replaceState({}, '', LIST);
  trackJobApplicationStep.mockClear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('JobBoardSnapshotActions', () => {
  it('opens the board at the search from the floating button, at every width', async () => {
    mountSnapshot(3000);
    const onOpen = vi.fn();
    render(<JobBoardSnapshotActions onOpen={onOpen} clearance={40} />);

    await vi.waitFor(() => expect(fab()).not.toBeNull());
    expect(fab()!.className).not.toMatch(/(^|\s)(md:)?hidden(\s|$)/);
    expect(fab()!.textContent).toContain('Cerca e filtra');
    fireEvent.click(fab()!);
    expect(onOpen).toHaveBeenCalledWith('search');
  });

  it('adds «load more» after a grid that ends below the fold, and takes it away on unmount', () => {
    const main = mountSnapshot(3000);
    const onOpen = vi.fn();
    const view = render(<JobBoardSnapshotActions onOpen={onOpen} clearance={0} />);
    const grid = main.querySelector('[data-listing-grid]')!;

    fireEvent.click(screen.getByRole('button', { name: 'Carica altri annunci' }));
    expect(onOpen).toHaveBeenCalledWith('results');
    expect(grid.nextElementSibling?.querySelector('button')).not.toBeNull();
    view.unmount();
    expect(grid.nextElementSibling).toBeNull();
  });

  it('adds nothing above the reader: no button when the grid ends on screen', () => {
    mountSnapshot(100);
    render(<JobBoardSnapshotActions onOpen={vi.fn()} clearance={0} />);
    expect(screen.queryByRole('button', { name: 'Carica altri annunci' })).toBeNull();
  });

  it('takes over only the «see all» link that points at this same page', () => {
    const main = mountSnapshot(3000);
    const onOpen = vi.fn();
    render(<JobBoardSnapshotActions onOpen={onOpen} clearance={0} />);
    const [same, other] = main.querySelectorAll('[data-primary-cta]');

    expect(click(other)).toBe(false);
    expect(click(same, { ctrlKey: true })).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
    expect(click(same)).toBe(true);
    expect(onOpen).toHaveBeenCalledWith('results');
  });

  it('records the first step of the application funnel for a static card, which keeps navigating', () => {
    const main = mountSnapshot(3000);
    const onOpen = vi.fn();
    render(<JobBoardSnapshotActions onOpen={onOpen} clearance={0} />);

    expect(click(main.querySelector('a.jc-link')!)).toBe(false);
    expect(trackJobApplicationStep).toHaveBeenCalledWith(
      { jobId: 'job-fixture-1', jobSlug: 'addetto-esempio', employerKey: 'esempio-logistica' },
      'list_select',
      { transport_type: 'beacon' },
    );
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('records no step for a card without the employer key: the journey would keep «unknown» to the end', () => {
    const main = mountSnapshot(3000);
    main.querySelector('[data-job-save]')!.removeAttribute('data-company-key');
    render(<JobBoardSnapshotActions onOpen={vi.fn()} clearance={0} />);

    expect(click(main.querySelector('a.jc-link')!)).toBe(false);
    expect(trackJobApplicationStep).not.toHaveBeenCalled();
  });

  it.each([
    '?assisted_application_order_id=ordine-esempio',
    '?assisted_application_review=ar1.esempio',
    '?spontanea=canale-esempio',
    '?application_concierge=1',
    '?application_concierge_service_id=servizio-esempio',
    '?alert=1',
  ])('asks for the app at once when the URL is %s, with nowhere to scroll', (search) => {
    window.history.replaceState({}, '', `${LIST}${search}`);
    mountSnapshot(3000);
    const onOpen = vi.fn();
    render(<JobBoardSnapshotActions onOpen={onOpen} clearance={0} />);
    expect(onOpen.mock.calls).toEqual([[]]);
  });

  it('asks for nothing when the URL only says where the reader comes from', () => {
    window.history.replaceState({}, '', `${LIST}?utm_source=newsletter&page=2`);
    mountSnapshot(3000);
    const onOpen = vi.fn();
    render(<JobBoardSnapshotActions onOpen={onOpen} clearance={0} />);
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('a release nobody asked for', () => {
  it('happens only at the top of the page', () => {
    expect(mayReleaseJobBoardSnapshotUnasked(0)).toBe(true);
    expect(mayReleaseJobBoardSnapshotUnasked(100)).toBe(true);
    expect(mayReleaseJobBoardSnapshotUnasked(2000)).toBe(false);
  });
});

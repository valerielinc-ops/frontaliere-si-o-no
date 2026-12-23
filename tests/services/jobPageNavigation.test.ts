// @vitest-environment jsdom
/**
 * services/jobPageNavigation.ts: probe a job's static page, leave for it with a
 * real load and say which document may put the list back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  JOB_LIST_RETURN_MAX_AGE_MS,
  jobListReturnForDocument,
  jobPageExists,
  leaveForJobPage,
  markJobListReturnApplied,
  readJobListReturn,
  restoreScrollPosition,
  type JobListView,
} from '@/services/jobPageNavigation';

const ORIGIN = 'https://frontaliereticino.ch';
const JOB = '/cerca-lavoro-ticino/magazziniere-esempio-chiasso/';

const view: JobListView = {
  listUrl: '/cerca-lavoro-ticino/?q=magazziniere&page=3',
  page: 3,
  mobileJobLimit: 32,
  scrollY: 1400,
  query: 'magazziniere',
  category: 'all',
  contract: 'all',
  company: 'all',
  dateRange: 'all',
  location: 'chiasso',
  sector: 'all',
  newOnly: false,
  sinceLastVisitOnly: false,
  savedOnly: false,
};

function fakeWindow(path: string, navigation?: { type: string; name: string }) {
  const url = new URL(path, ORIGIN);
  const assign = vi.fn();
  const win = {
    location: { href: url.href, origin: url.origin, assign },
    sessionStorage: window.sessionStorage,
    performance: { getEntriesByType: () => (navigation ? [navigation] : []) },
    setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
    clearTimeout: (id: number) => window.clearTimeout(id),
  };
  return { win: win as unknown as Window, assign };
}

beforeEach(() => {
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('jobPageExists', () => {
  const probe = (answer: { ok: boolean; url?: string }) => {
    const { win } = fakeWindow('/cerca-lavoro-ticino/');
    const fetchMock = vi.fn(async () => ({ url: '', ...answer }));
    Object.assign(win, { fetch: fetchMock });
    return { result: jobPageExists(JOB, { win }), fetchMock };
  };

  it('asks for the headers of the very href', async () => {
    const { result, fetchMock } = probe({ ok: true, url: `${ORIGIN}${JOB}` });
    await expect(result).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(`${ORIGIN}${JOB}`, expect.objectContaining({ method: 'HEAD' }));
  });

  it('accepts the trailing-slash redirect of the same page', async () => {
    await expect(probe({ ok: true, url: `${ORIGIN}${JOB.slice(0, -1)}` }).result).resolves.toBe(true);
  });

  it('rejects a page not published yet, or one that redirects to the canton list', async () => {
    await expect(probe({ ok: false }).result).resolves.toBe(false);
    await expect(probe({ ok: true, url: `${ORIGIN}/cerca-lavoro-ticino/` }).result).resolves.toBe(false);
  });

  it('gives up on a slow network', async () => {
    vi.useFakeTimers();
    const { win } = fakeWindow('/cerca-lavoro-ticino/');
    Object.assign(win, {
      fetch: (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    });
    const result = jobPageExists(JOB, { win });
    await vi.advanceTimersByTimeAsync(1600);
    await expect(result).resolves.toBe(false);
  });
});

describe('leaveForJobPage', () => {
  it('keeps the list, then loads the href', () => {
    const { win, assign } = fakeWindow(view.listUrl);
    leaveForJobPage(JOB, view, win);
    expect(assign).toHaveBeenCalledWith(JOB);
    expect(readJobListReturn(win)).toMatchObject({ ...view, jobPaths: [JOB.slice(0, -1)] });
  });

  it('keeps the job pages already reached from the same list', () => {
    leaveForJobPage(JOB, view, fakeWindow(view.listUrl).win);
    const related = '/cerca-lavoro-ticino/autista-esempio-mendrisio/';
    leaveForJobPage(related, view, fakeWindow(JOB).win);
    expect(readJobListReturn(window)?.jobPaths).toEqual([JOB.slice(0, -1), related.slice(0, -1)]);
  });

  it('forgets an old list when this document never showed one', () => {
    leaveForJobPage(JOB, view, fakeWindow(view.listUrl).win);
    const { win, assign } = fakeWindow(JOB);
    leaveForJobPage('/cerca-lavoro-ticino/altro-annuncio/', null, win);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(readJobListReturn(win)).toBeNull();
  });

  it('still opens the job when storage refuses', () => {
    const { win, assign } = fakeWindow(view.listUrl);
    Object.assign(win, {
      sessionStorage: { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} },
    });
    leaveForJobPage(JOB, view, win);
    expect(assign).toHaveBeenCalledWith(JOB);
  });
});

describe('jobListReturnForDocument', () => {
  beforeEach(() => {
    leaveForJobPage(JOB, view, fakeWindow(view.listUrl).win);
  });

  it('gives the job page reached the list to return to', () => {
    const { win } = fakeWindow(JOB, { type: 'navigate', name: `${ORIGIN}${JOB}` });
    expect(jobListReturnForDocument(win)).toMatchObject({ kind: 'job', state: { page: 3 } });
  });

  it('gives the list loaded again by the back button its state, once', () => {
    const entry = { type: 'back_forward', name: `${ORIGIN}${view.listUrl}` };
    // The board's own mount effects drop ?page= before the restore runs.
    const { win } = fakeWindow('/cerca-lavoro-ticino/?q=magazziniere', entry);
    const found = jobListReturnForDocument(win);
    expect(found).toMatchObject({ kind: 'list', state: { page: 3, scrollY: 1400 } });
    markJobListReturnApplied(found!.state);
    expect(jobListReturnForDocument(win)).toBeNull();
  });

  it.each([
    ['a list opened afresh', view.listUrl, { type: 'navigate', name: `${ORIGIN}${view.listUrl}` }],
    ['another list reached with back', '/cerca-lavoro-zurigo/', { type: 'back_forward', name: `${ORIGIN}/cerca-lavoro-zurigo/` }],
    ['a list reached in the SPA after a back to another page', view.listUrl, { type: 'back_forward', name: `${ORIGIN}/calcola-stipendio/` }],
  ])('ignores %s', (_label, path, entry) => {
    expect(jobListReturnForDocument(fakeWindow(path, entry).win)).toBeNull();
  });

  it('expires', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + JOB_LIST_RETURN_MAX_AGE_MS + 1);
    expect(jobListReturnForDocument(fakeWindow(JOB).win)).toBeNull();
  });
});

describe('restoreScrollPosition', () => {
  const scroller = () => {
    let height = 500;
    const win = Object.assign(new EventTarget(), {
      scrollY: 0,
      scrollTo: ({ top }: { top: number }) => { win.scrollY = Math.min(top, height); },
      requestAnimationFrame: (fn: () => void) => window.setTimeout(fn, 16),
      setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
    });
    return { win, grow: () => { height = 5000; } };
  };

  it('retries until the list is tall enough', async () => {
    vi.useFakeTimers();
    const { win, grow } = scroller();
    restoreScrollPosition(1400, win as unknown as Window);
    await vi.advanceTimersByTimeAsync(250);
    expect(win.scrollY).toBe(500);
    grow();
    await vi.advanceTimersByTimeAsync(200);
    expect(win.scrollY).toBe(1400);
  });

  it('stops as soon as the visitor scrolls', async () => {
    vi.useFakeTimers();
    const { win, grow } = scroller();
    restoreScrollPosition(1400, win as unknown as Window);
    await vi.advanceTimersByTimeAsync(120);
    win.dispatchEvent(new Event('wheel'));
    grow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(win.scrollY).toBe(500);
  });
});

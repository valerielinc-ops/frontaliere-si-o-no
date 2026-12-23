/**
 * Opening a job with a real page load (instead of the SPA route change) without
 * losing the list the visitor came from. No React: any surface that decides to
 * leave the SPA for a job page can use it.
 *
 * The list state lives in the board's React state, which the new document does
 * not have. It is parked in session storage before leaving and read back:
 * - on the job page reached that way, for "back to the jobs" (an SPA route
 *   change in the new document);
 * - on the list's own URL reached again with the browser's back button, when
 *   the back-forward cache did not keep the old document.
 */

/** The list as it was: what a new document cannot rebuild from the list URL alone. */
export interface JobListView {
  /** Pathname and query of the list page. */
  listUrl: string;
  page: number;
  mobileJobLimit: number;
  scrollY: number;
  query: string;
  category: string;
  contract: string;
  company: string;
  dateRange: string;
  location: string;
  sector: string;
  newOnly: boolean;
  sinceLastVisitOnly: boolean;
  savedOnly: boolean;
}

export interface JobListReturn extends JobListView {
  /** Job pages of this list reached with a page load, oldest first. */
  jobPaths: string[];
  at: number;
}

const STORAGE_KEY = 'frontaliere_job_list_return_v1';
/** Same life as an application journey: an older list is not "where I was". */
export const JOB_LIST_RETURN_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_JOB_PATHS = 20;
/** A click must not hang on a slow network: past this the job opens in the SPA. */
export const JOB_PAGE_PROBE_TIMEOUT_MS = 1500;

function samePath(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

function pathOf(url: string, win: Window): string {
  try {
    return samePath(new URL(url, win.location.origin).pathname);
  } catch {
    return '';
  }
}

/**
 * Whether the job's static page answers at this very URL. A job newer than the
 * last page publication is in the list but has no page yet: the edge answers
 * 404, or redirects to the canton's list. Either way the SPA must keep it.
 */
export async function jobPageExists(
  href: string,
  { win = window, timeoutMs = JOB_PAGE_PROBE_TIMEOUT_MS }: { win?: Window; timeoutMs?: number } = {},
): Promise<boolean> {
  const controller = new AbortController();
  const timer = win.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const target = new URL(href, win.location.origin);
    if (target.origin !== win.location.origin) return false;
    const response = await win.fetch(target.href, { method: 'HEAD', signal: controller.signal });
    return response.ok && pathOf(response.url || target.href, win) === samePath(target.pathname);
  } catch {
    return false;
  } finally {
    win.clearTimeout(timer);
  }
}

export function readJobListReturn(win: Window = window): JobListReturn | null {
  try {
    const raw = win.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<JobListReturn> | null;
    if (!value || typeof value.listUrl !== 'string' || !Array.isArray(value.jobPaths)) return null;
    const age = typeof value.at === 'number' ? Date.now() - value.at : Number.NaN;
    if (!(age >= 0 && age <= JOB_LIST_RETURN_MAX_AGE_MS)) return null;
    const numbers = [value.page, value.mobileJobLimit, value.scrollY];
    const texts = [value.query, value.category, value.contract, value.company, value.dateRange, value.location, value.sector];
    if (!numbers.every((n) => Number.isFinite(n)) || !texts.every((t) => typeof t === 'string')) return null;
    return value as JobListReturn;
  } catch {
    return null;
  }
}

/**
 * Keep `view` (null when this document never showed a list) for the way back
 * from the job page at `href`.
 */
export function parkJobList(href: string, view: JobListView | null, win: Window = window): void {
  try {
    if (view) {
      const previous = readJobListReturn(win);
      const known = previous?.listUrl === view.listUrl ? previous.jobPaths : [];
      // The page being left counts too: a related job is opened from a job page
      // that the browser's back button loads again.
      const jobPaths = [...new Set([...known, pathOf(win.location.href, win), pathOf(href, win)])]
        .filter((path) => path !== pathOf(view.listUrl, win))
        .slice(-MAX_JOB_PATHS);
      win.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...view, jobPaths, at: Date.now() }));
    } else {
      win.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* Without storage the job still opens; only the list position is lost. */
  }
}

/** Leave for the job page with a real load. */
export function leaveForJobPage(href: string, view: JobListView | null, win: Window = window): void {
  parkJobList(href, view, win);
  win.location.assign(href);
}

/** The history entry this document applied its list to, so it is applied once. */
let appliedReturnAt: number | null = null;

export function markJobListReturnApplied(state: JobListReturn): void {
  appliedReturnAt = state.at;
}

/**
 * What the parked list means for this document:
 * - `list`: the list itself, loaded again by the back button: put it back now;
 * - `job`: a job page of that list: put the list back when the visitor returns.
 */
export function jobListReturnForDocument(
  win: Window = window,
): { kind: 'list' | 'job'; state: JobListReturn } | null {
  const state = readJobListReturn(win);
  if (!state) return null;
  const current = pathOf(win.location.href, win);
  if (state.jobPaths.includes(current)) return { kind: 'job', state };
  const entry = win.performance?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (entry?.type !== 'back_forward' || state.at === appliedReturnAt) return null;
  let loaded = '';
  try {
    const url = new URL(entry.name);
    loaded = `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
  return loaded === state.listUrl && current === pathOf(state.listUrl, win) ? { kind: 'list', state } : null;
}

const SCROLL_RETRY_MS = 100;
const SCROLL_RETRIES = 20;

/**
 * Scroll back to `y`. The cards and ad slots above it can still be landing, so
 * it retries until the page is tall enough, and stops as soon as the visitor
 * scrolls on their own.
 */
export function restoreScrollPosition(y: number, win: Window = window): void {
  let tries = 0;
  let stopped = false;
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  const stop = () => {
    stopped = true;
    for (const event of events) win.removeEventListener(event, stop, true);
  };
  for (const event of events) win.addEventListener(event, stop, { capture: true, passive: true });
  const step = () => {
    if (stopped) return;
    win.scrollTo({ top: y, behavior: 'instant' });
    tries += 1;
    if (Math.abs(win.scrollY - y) <= 2 || tries >= SCROLL_RETRIES) stop();
    else win.setTimeout(step, SCROLL_RETRY_MS);
  };
  win.requestAnimationFrame(step);
}

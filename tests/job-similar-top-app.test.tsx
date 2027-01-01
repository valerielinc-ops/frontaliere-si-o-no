/**
 * V11 in the app: the half of the page and the three offers come from the served HTML, printed here by
 * the emitter's own builder. In the trial half the job view shows those offers and one email invite;
 * in the other, and without the trial, it is the view of today.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ alerts: [] as unknown[], saved: [] as unknown[] }));

vi.unmock('@/services/analytics');
vi.mock('@/services/firebase', () => ({
  getAnalytics: vi.fn(async () => ({})),
  getApp: vi.fn(async () => ({})),
  getConfigValue: vi.fn(async (key: string) => (key === 'ENABLE_JOB_ALERTS' ? 'true' : '')),
  getPublicConfigValue: vi.fn(async () => ''),
}));
// A reader who has been on the page long enough for every prompt.
vi.mock('@/hooks/useJobReadingIntent', () => ({ useJobReadingIntent: () => true }));
vi.mock('@/services/jobAlertService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobAlertService')>()),
  getUserAlerts: vi.fn(async () => state.alerts),
}));
vi.mock('@/services/savedJobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/savedJobsService')>()),
  loadSavedJobs: () => state.saved,
}));
vi.mock('@/components/community/JobDetailAlertPrompt', () => ({ default: () => <p data-invite="toast" /> }));
vi.mock('@/components/community/SavedJobsAlertNudge', () => ({ default: () => <p data-invite="saved" /> }));
vi.mock('@/components/community/JobBoardFilterAlertCta', () => ({
  default: ({ label, formOrigin }: { label?: string; formOrigin: string }) => <button type="button" data-invite={formOrigin}>{label ?? 'today'}</button>,
}));
vi.mock('@/components/community/JobDetailJobAlertButton', () => ({
  default: ({ label, jobId }: { label?: string; jobId: string | null }) => <button type="button" data-invite="button" data-pin={jobId ?? ''}>{label ?? 'today'}</button>,
}));

const job = vi.hoisted(() => ({
  id: 'job-fixture-1',
  slug: 'addetto-logistica-esempio-mendrisio-1',
  slugByLocale: { it: 'addetto-logistica-esempio-mendrisio-1' },
  title: 'Addetto logistica',
  titleByLocale: { it: 'Addetto logistica' },
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: 'https://jobs.example.ch/addetto-1',
  description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
  category: 'logistics',
  postedDate: new Date().toISOString().slice(0, 10),
  crawledAt: new Date().toISOString(),
}));
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...job }]),
  fetchAllJobs: vi.fn(async () => [{ ...job }]),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import { logEvent } from 'firebase/analytics';
import { renderSimilarTop } from '@/build-plugins/shared/similarTopSection';
import type { SimilarTopGroup } from '@/build-plugins/shared/similarTopExperiment.mjs';
import JobBoard from '@/components/community/JobBoard';
import { loadJobDetailRuntime } from '@/hooks/useJobDetailRuntime';
import { StaticPageFrameProvider } from '@/components/shared/StaticPageFrame';
import { Analytics, JOB_SIMILAR_TOP_EXPERIMENT_ID } from '@/services/analytics';
import { loadBlogMeta } from '@/services/i18n';
import { NavigationContext } from '@/services/NavigationContext';
import { captureEvent } from '@/services/posthog';
import { preloadBlogData } from '@/services/router';
import { captureStaticPageFrame, type StaticPageFrame } from '@/services/staticPageFrame';
import { invalidateUserAlertsCache } from '@/services/userAlertsCache';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const path = `/cerca-lavoro-ticino/${job.slug}/`;
const offers = ['bagnino', 'custode', 'giardiniere'].map((slug) => `https://frontaliereticino.ch/cerca-lavoro-ticino/${slug}/`);
const reader = { uid: 'reader-fixture', email: 'reader@example.invalid' };

/** The served page as the emitter writes it, read the way index.tsx does. */
function served(group: SimilarTopGroup | null): StaticPageFrame {
  const cards = offers.map((href) => `<li class="rj"><a href="${href}" class="rja"><div class="rjw">Annuncio</div></a></li>`);
  const { mainAttr, section } = renderSimilarTop({
    group, locale: 'it', cards, sectionPath: '/cerca-lavoro-ticino/', category: 'logistics', title: job.title,
  });
  document.body.innerHTML = `<div id="root"></div><main class="seo-static-content static-job-page"${mainAttr}><h1>${job.title}</h1>${section}</main>`;
  (window as unknown as { __JOB_SEED__?: unknown }).__JOB_SEED__ = { ...job };
  window.history.replaceState({}, '', path);
  const frame = captureStaticPageFrame(document.getElementById('root')!, { activeTab: 'job-board', jobSlug: job.slug }, path);
  document.body.innerHTML = '';
  return frame!;
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
};
const invites = () => [...document.querySelectorAll<HTMLElement>('[data-invite]')].map((node) => node.dataset.invite);
const box = () => document.querySelector<HTMLElement>('.similar-top-invite');
const ga4 = (name: string) => vi.mocked(logEvent).mock.calls.filter((call) => call[1] === name).map((call) => call[2] as Record<string, unknown>);
/** Another trial of the job page reports its own exposure under the same event name. */
const exposures = () => ga4('experiment_assigned').filter((event) => event.experiment_id === JOB_SIMILAR_TOP_EXPERIMENT_ID);
const LATE = { timeout: 8000 };

async function open(group: SimilarTopGroup | null, signedIn: boolean, frame: StaticPageFrame | null = served(group)) {
  const tree = (value: StaticPageFrame | null) => (
    <NavigationContext.Provider value={navigation}>
      <StaticPageFrameProvider value={value}>
        <JobBoard initialJobSlug={job.slug} authUser={(signedIn ? reader : null) as never} authLoading={false} isLoggedIn={signedIn} />
      </StaticPageFrameProvider>
    </NavigationContext.Provider>
  );
  const view = render(tree(frame));
  await waitFor(() => expect(document.body.textContent).toContain(job.company), LATE);
  await settle();
  return { leaveServedPage: async () => { view.rerender(tree(null)); await settle(); } };
}

// The side column leaves the postal code out for good when its file takes more than
// `PLACE_FACTS_MAX_WAIT_MS`: on a busy machine the first mount never showed it.
// The related articles wait for three files, large enough to arrive after the page has stood
// still for a whole run of checks: the second mount showed them and the first did not.
beforeAll(async () => {
  await Promise.all([loadJobDetailRuntime(), loadBlogMeta(), preloadBlogData(), import('@/data/blog-articles-data')]);
}, 60_000);
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  invalidateUserAlertsCache();
  Object.assign(state, { alerts: [], saved: [] });
  vi.mocked(logEvent).mockClear();
  vi.mocked(captureEvent).mockClear();
});
afterEach(() => {
  cleanup();
  Analytics.setJobSimilarTopVariant(null);
  delete (window as unknown as { __JOB_SEED__?: unknown }).__JOB_SEED__;
});

describe('without the trial and in the half that stays as it is', () => {
  it('the frame of a page out of the trial has nothing new in it', () => {
    const frame = served(null);
    expect(frame).not.toHaveProperty('similarTopGroup');
    expect(frame).not.toHaveProperty('similarTop');
  });

  it.each([['before the sign-in', false], ['signed in', true]])('the job view is the same, %s', async (_name, signedIn) => {
    const shown: string[] = [];
    for (const group of [null, 'control'] as const) {
      await open(group, signedIn);
      // The first mount of the file also loads the parts that come after the job, and
      // on a busy machine they come seconds later: the page is compared only when a
      // run of checks has found it unchanged, with nothing still being saved.
      let html = '';
      let unchanged = 0;
      await waitFor(() => {
        const before = html;
        html = document.body.innerHTML;
        unchanged = html === before ? unchanged + 1 : 0;
        // Shown to a reader who has signed in, once the whole ad has arrived.
        if (signedIn) expect(document.body.textContent).toContain('CAP: 6850');
        expect(document.body.textContent).not.toContain('Salvataggio…');
        expect(unchanged).toBeGreaterThanOrEqual(10);
      }, { timeout: 20000, interval: 100 });
      expect(document.querySelector('.similar-top')).toBeNull();
      expect(box()).toBeNull();
      shown.push(html);
      cleanup();
    }
    // React numbers the ids of each mount. The profile has no server here, and the
    // notice that says so comes late: it can show in one mount and not in the other.
    const plain = shown.map((html) => html
      .replace(/(?:_r_|:r)[0-9a-z]+(?:_|:)/g, 'id')
      .replace(/<p role="alert"[^>]*>[^<]*<\/p>/g, ''));
    expect(plain[1]).toBe(plain[0]);
  }, 60000);

  it('keeps its own email invites', async () => {
    await open('control', true);
    await waitFor(() => expect(invites()).toEqual(['toast']), LATE);
  });
});

describe('in the trial half', () => {
  it.each([['before the sign-in', false], ['signed in', true]])('shows the served offers and one invite, %s', async (_name, signedIn) => {
    await open('test', signedIn);
    await waitFor(() => expect(invites()).toEqual([signedIn ? 'button' : 'job_detail_anonymous']), LATE);
    const block = document.querySelector('.similar-top')!;
    expect([...block.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(offers);
    expect(document.querySelectorAll('.similar-top')).toHaveLength(1);
    const invite = document.querySelector<HTMLElement>('[data-invite]')!;
    expect(box()!.contains(invite)).toBe(true);
    // Its own words, about similar jobs, and never the pin on this one ad.
    expect(invite.textContent).not.toBe('today');
    expect(invite.dataset.pin ?? '').toBe('');
    const gate = document.getElementById('job-auth-gate');
    if (signedIn) expect(gate).toBeNull();
    else expect(gate!.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the saved-jobs nudge for another page', async () => {
    state.saved = ['a', 'b', 'c'].map((id) => ({ id, slug: id, title: id, company: id, canton: 'TI', category: 'tech', savedAt: 1 }));
    const { leaveServedPage } = await open('test', true);
    await waitFor(() => expect(invites()).toEqual(['button']), LATE);
    await act(async () => { await new Promise((done) => { setTimeout(done, 1600); }); });
    expect(invites()).toEqual(['button']);
    await leaveServedPage();
    await waitFor(() => expect(invites()).toContain('saved'), LATE);
    expect(document.querySelector('.similar-top')).toBeNull();
  });

  it('leaves the place of the invite empty for someone who already has that alert', async () => {
    // Quota full: no category name to guess.
    state.alerts = Array.from({ length: 50 }, (_, i) => ({ id: `alert-${i}`, active: true, keywords: [`k${i}`] }));
    await open('test', true);
    await settle();
    expect(document.querySelectorAll('.similar-top a')).toHaveLength(3);
    expect(invites()).toEqual([]);
    expect(box()!.childElementCount).toBe(0);
  });

  it('goes back to the view of today on a page reached inside the app, with no half and no new exposure', async () => {
    const { leaveServedPage } = await open('test', true);
    await leaveServedPage();
    expect(document.querySelector('.similar-top')).toBeNull();
    await waitFor(() => expect(invites()).toEqual(['toast']), LATE);
    expect(exposures()).toHaveLength(1);
    Analytics.trackJobAlertCtaShown('job_detail_prompt', 'Logistica');
    await waitFor(() => expect(ga4('job_alert_cta_shown').length).toBeGreaterThan(0));
    expect(ga4('job_alert_cta_shown').at(-1)).not.toHaveProperty('experiment_id');
  });
});

describe('what is measured, in Firebase Analytics only', () => {
  const tag = (variant: string) => ({ experiment_id: JOB_SIMILAR_TOP_EXPERIMENT_ID, variant });

  it.each(['test', 'control'] as const)('one exposure and the half on the events that were already there: %s', async (group) => {
    await open(group, false);
    await waitFor(() => expect(exposures()).toHaveLength(1), LATE);
    expect(exposures()[0]).toMatchObject({ ...tag(group), job_slug: job.slug });

    Analytics.trackJobAlertCtaShown('job_detail_anonymous', 'Logistica');
    Analytics.trackJobMatchSimilarClick(job.slug, 'custode', 'category', 0);
    await waitFor(() => expect(ga4('job_match_similar_click')).toHaveLength(1));
    expect(ga4('job_alert_cta_shown').at(-1)).toMatchObject({ ...tag(group), cta_surface: 'job_detail_anonymous' });
    expect(ga4('job_match_similar_click')[0]).toMatchObject(tag(group));
    expect(JSON.stringify(vi.mocked(captureEvent).mock.calls)).not.toContain(JOB_SIMILAR_TOP_EXPERIMENT_ID);
  });

  it('counts the tap on one of the three offers with its place', async () => {
    await open('test', false);
    const link = document.querySelectorAll<HTMLAnchorElement>('.similar-top a')[1];
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link.firstElementChild!);
    await waitFor(() => expect(ga4('job_similar_top_click')).toHaveLength(1));
    expect(ga4('job_similar_top_click')[0]).toMatchObject({ ...tag('test'), source_job_slug: job.slug, matched_job_slug: 'custode', position: 1 });
    expect(vi.mocked(captureEvent).mock.calls.some(([name]) => name === 'job_similar_top_click')).toBe(false);
  });

  it('sends nothing without the trial', async () => {
    await open(null, false);
    Analytics.trackJobMatchSimilarClick(job.slug, 'custode', 'category', 0);
    await waitFor(() => expect(ga4('job_match_similar_click')).toHaveLength(1));
    expect(ga4('job_match_similar_click')[0]).not.toHaveProperty('experiment_id');
    expect(exposures()).toEqual([]);
  });
});

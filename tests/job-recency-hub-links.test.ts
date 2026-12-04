import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RECENCY_HUB_MAX_LINKED_JOBS,
  buildJobRecencyLandingModel,
  type JobRecencyVariant,
} from '../build-plugins/jobRecencyLanding';
import {
  jobRecencyPagesPlugin,
  renderRecencyCompactListHtml,
} from '../build-plugins/jobRecencyPagesPlugin';
import { setActiveJobSitemapLocs } from '../build-plugins/shared/buildSignals';
import { reset as resetWriteRegistry } from '../build-plugins/sharedWriteRegistry';
import {
  RECENCY_HUB_LINK_LABEL,
  recencyHubPath,
} from '../build-plugins/shared/recencyHubLink';
import {
  renderTiHubLatestJobsBlock,
  type TiHubInventoryStats,
} from '../build-plugins/shared/tiHubLatestJobs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const SECTION = { it: 'cerca-lavoro-ticino', en: 'find-jobs-ticino', de: 'jobs-im-tessin', fr: 'trouver-emploi-tessin' } as const;
const PREFIX = { it: '', en: '/en', de: '/de', fr: '/fr' } as const;
const BASE = 'https://frontaliereticino.ch';

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function job(slug: string, postedHoursAgo: number, extra: Record<string, unknown> = {}) {
  const posted = hoursAgo(postedHoursAgo);
  return {
    slug,
    title: `Titolo ${slug}`,
    company: `Azienda ${slug}`,
    location: 'Lugano',
    canton: 'TI',
    postingDateSource: 'reported',
    datePosted: posted,
    postedDate: posted,
    crawledAt: posted,
    ...extra,
  };
}

const modelOptions = (jobs: Array<Record<string, unknown>>, locale: (typeof LOCALES)[number], extra = {}) => ({
  jobs,
  locale,
  variant: 'last-3-days' as JobRecencyVariant,
  now: new Date(),
  localizedSlug: (j: Record<string, unknown>) => String(j.slug),
  baseUrl: BASE,
  sectionSlug: SECTION[locale],
  localePrefix: PREFIX[locale],
  ...extra,
});

describe('recency hub model: every admitted job of the window is linked', () => {
  it.each(LOCALES)('%s: window of 72 hours, newest first, cards then compact rows', (locale) => {
    const jobs = [
      job('vecchio', 80),
      job('terzo', 60),
      job('primo', 1),
      job('secondo', 30),
      job('quarto', 71),
    ];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, locale, { maxJobs: 2, maxLinkedJobs: 10 }));
    // 'vecchio' is outside the 72 h window.
    expect(model.totalJobs).toBe(4);
    expect(model.jobs.map((j) => j.slug)).toEqual(['primo', 'secondo']);
    expect(model.moreJobs.map((j) => j.href)).toEqual([
      `${BASE}${PREFIX[locale]}/${SECTION[locale]}/terzo/`,
      `${BASE}${PREFIX[locale]}/${SECTION[locale]}/quarto/`,
    ]);
  });

  it('without maxLinkedJobs there is no compact list (router/legacy callers)', () => {
    const model = buildJobRecencyLandingModel(modelOptions([job('a', 1), job('b', 2), job('c', 3)], 'it', { maxJobs: 1 }));
    expect(model.jobs).toHaveLength(1);
    expect(model.moreJobs).toEqual([]);
    expect(model.totalJobs).toBe(3);
  });

  it('the admission gate runs before counting: only indexable URLs are linked and counted', () => {
    const jobs = [job('indicizzabile', 1), job('noindex', 2), job('altro', 3)];
    const admitted = new Set([`${BASE}/cerca-lavoro-ticino/indicizzabile/`, `${BASE}/cerca-lavoro-ticino/altro/`]);
    const seen: string[] = [];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', {
      maxJobs: 1,
      maxLinkedJobs: 10,
      isLinkable: (_j: unknown, href: string) => { seen.push(href); return admitted.has(href); },
    }));
    expect(model.totalJobs).toBe(2);
    expect([...model.jobs.map((j) => j.href), ...model.moreJobs.map((j) => j.href)]).toEqual([
      `${BASE}/cerca-lavoro-ticino/indicizzabile/`,
      `${BASE}/cerca-lavoro-ticino/altro/`,
    ]);
    expect(seen).toContain(`${BASE}/cerca-lavoro-ticino/noindex/`);
  });

  it('two postings on one canonical URL are linked once, keeping the freshest', () => {
    const jobs = [job('uguale', 50, { company: 'Vecchia' }), job('uguale', 2, { company: 'Fresca' })];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxJobs: 1, maxLinkedJobs: 5 }));
    expect(model.totalJobs).toBe(1);
    expect(model.jobs[0].company).toBe('Fresca');
    expect(model.moreJobs).toEqual([]);
  });

  it('caps cards plus compact rows at maxLinkedJobs and drops the OLDEST of the window', () => {
    const jobs = Array.from({ length: 12 }, (_, i) => job(`j${i}`, i + 1));
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxJobs: 3, maxLinkedJobs: 8 }));
    expect(model.jobs).toHaveLength(3);
    expect(model.moreJobs).toHaveLength(5);
    expect(model.moreJobs.at(-1)!.href).toContain('/j7/');
    expect(RECENCY_HUB_MAX_LINKED_JOBS).toBeGreaterThan(30);
  });

  it('provenance is untouched: a first-seen-only job is not promoted to a publication date', () => {
    const observed = job('osservato', 1, { postingDateSource: 'unknown', firstSeenAt: hoursAgo(1) });
    const model = buildJobRecencyLandingModel(modelOptions([observed, job('riportato', 2)], 'it', { maxJobs: 1, maxLinkedJobs: 5 }));
    expect(model.totalJobs).toBe(1);
    expect(model.jobs[0].slug).toBe('riportato');
  });
});

describe('compact list markup', () => {
  const rows = [
    { title: 'Cuoco & pizzaiolo', company: 'Rossi "SA"', location: 'Locarno', href: `${BASE}/cerca-lavoro-ticino/cuoco/` },
    { title: 'Operatore', company: '', location: 'Bern', href: `${BASE}/cerca-lavoro-berna/operatore` },
  ];

  it('emits relative hrefs with the trailing slash, escaped text and a 44px tap target', () => {
    const html = renderRecencyCompactListHtml(rows, 'Tutti gli annunci');
    expect(html).toContain('href="/cerca-lavoro-ticino/cuoco/"');
    expect(html).toContain('href="/cerca-lavoro-berna/operatore/"');
    expect(html).not.toContain(BASE);
    expect(html).toContain('Cuoco &amp; pizzaiolo');
    expect(html).toContain('Rossi &quot;SA&quot;');
    expect(html).toContain('min-height:44px');
    expect(html).toContain('<h2');
    expect((html.match(/<a /g) || []).length).toBe(2);
  });

  it('is empty when there is nothing beyond the cards', () => {
    expect(renderRecencyCompactListHtml([], 'x')).toBe('');
  });

  it('uses semantic colour tokens only', () => {
    const html = renderRecencyCompactListHtml(rows, 'x');
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toContain('text-slate-400');
  });
});

describe('links from the Ticino hub and the canton hubs to the recency hub', () => {
  it.each(LOCALES)('%s: href is the canonical last-3-days hub with the trailing slash', (locale) => {
    const hrefs: Record<(typeof LOCALES)[number], string> = {
      it: '/cerca-lavoro-ticino/ultimi-3-giorni/',
      en: '/en/find-jobs-ticino/last-3-days/',
      de: '/de/jobs-im-tessin/letzte-3-tage/',
      fr: '/fr/trouver-emploi-tessin/derniers-3-jours/',
    };
    expect(recencyHubPath(locale)).toBe(hrefs[locale]);
    expect(RECENCY_HUB_LINK_LABEL[locale].length).toBeGreaterThan(10);
  });

  it('Italian anchor text is the one the brief asks for', () => {
    expect(RECENCY_HUB_LINK_LABEL.it).toBe('Annunci degli ultimi 3 giorni');
  });

  const stats: TiHubInventoryStats = { topCity: null, employerCount: 0, topEmployer: null };
  const cards = [{ job: { title: 'T', company: 'C', location: 'Lugano', canton: 'TI', datePosted: hoursAgo(5) } as never, href: `${BASE}/cerca-lavoro-ticino/t/` }];

  it.each(LOCALES)('%s: the Ticino hub data area carries a visible, descriptive link', (locale) => {
    const html = renderTiHubLatestJobsBlock({
      locale,
      jobs: cards,
      stats,
      todayHref: `${PREFIX[locale]}/x/oggi/`,
      allHref: `${PREFIX[locale]}/x/tutti/`,
      recencyHref: recencyHubPath(locale),
    });
    expect(html).toContain(`<a data-recency-hub-link href="${recencyHubPath(locale)}">${RECENCY_HUB_LINK_LABEL[locale]}</a>`);
  });

  it('no recency href, no link (older callers keep their markup)', () => {
    const html = renderTiHubLatestJobsBlock({ locale: 'it', jobs: cards, stats, todayHref: '/a/', allHref: '/b/' });
    expect(html).not.toContain('data-recency-hub-link');
  });
});

describe('static rendering of the recency hubs', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'recency-hub-links-'));
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    resetWriteRegistry();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('FAST_BUILD', '');
  });

  afterEach(() => {
    setActiveJobSitemapLocs(null);
    resetWriteRegistry();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const read = (locale: (typeof LOCALES)[number], variantSlug: string) =>
    fs.readFileSync(path.join(root, 'dist', `${PREFIX[locale]}/${SECTION[locale]}/${variantSlug}/index.html`.replace(/^\//, '')), 'utf8');

  const anchors = (html: string, prefix: string) =>
    [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h.startsWith(prefix));

  it.each(LOCALES)('%s: the hub HTML links every admitted window job and none of the others', async (locale) => {
    // 40 admitted jobs inside the window (more than the 30 rich cards), one
    // not admitted (noindex), one outside the window.
    const admitted = Array.from({ length: 40 }, (_, i) => job(`attivo-${i}`, i + 1));
    const jobs = [...admitted, job('non-indicizzabile', 0.5), job('scaduto-da-giorni', 200)];
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(jobs));
    setActiveJobSitemapLocs(new Set(admitted.map((j) => `${BASE}${PREFIX[locale]}/${SECTION[locale]}/${j.slug}/`)));
    // The registry holds only this locale's URLs: the other three hubs of the
    // run are empty-state pages, and only this locale's hub is asserted.

    await (jobRecencyPagesPlugin(root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const html = read(locale, locale === 'it' ? 'ultimi-3-giorni' : { en: 'last-3-days', de: 'letzte-3-tage', fr: 'derniers-3-jours' }[locale]);
    const jobLinks = anchors(html, `${PREFIX[locale]}/${SECTION[locale]}/`).filter((h) => /\/attivo-|non-indicizzabile|scaduto/.test(h));
    const normalized = jobLinks.map((h) => h.replace(BASE, ''));
    const unique = new Set(normalized);
    for (const j of admitted) expect(unique, j.slug).toContain(`${PREFIX[locale]}/${SECTION[locale]}/${j.slug}/`);
    expect([...unique].some((h) => h.includes('non-indicizzabile'))).toBe(false);
    expect([...unique].some((h) => h.includes('scaduto-da-giorni'))).toBe(false);
    expect(html).toContain('data-recency-all-jobs');
    for (const href of unique) expect(href.endsWith('/'), href).toBe(true);
    // Newest first: the freshest posting comes before the oldest one.
    expect(html.indexOf('/attivo-0/')).toBeLessThan(html.indexOf('/attivo-39/'));
  });

  it('with no registry (FAST_BUILD / no jobs producer) the window is unfiltered, as before', async () => {
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([job('uno', 1), job('due', 2)]));
    setActiveJobSitemapLocs(null);
    await (jobRecencyPagesPlugin(root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    const html = read('it', 'ultimi-3-giorni');
    expect(html).toContain('/cerca-lavoro-ticino/uno/');
    expect(html).toContain('/cerca-lavoro-ticino/due/');
  });
});

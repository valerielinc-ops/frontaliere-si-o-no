import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JOB_RECENCY_LANDING_SLUGS,
  RECENCY_HUB_MAX_LINKED_JOBS,
  buildJobRecencyLandingModel,
  type JobRecencyVariant,
} from '../build-plugins/jobRecencyLanding';
import {
  jobRecencyPagesPlugin,
  renderRecencyCompactListHtml,
} from '../build-plugins/jobRecencyPagesPlugin';
import {
  setActiveJobSitemapLocs,
  setJobSitemapAllowlist,
} from '../build-plugins/shared/buildSignals';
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

describe('optional fresh-language metadata on compact rows', () => {
  it('fills all three compact lists and leaves the default row shape unchanged', () => {
    const jobs = [
      job('main-row', 1, { id: 'main-row' }),
      job('other-canton-row', 2, { id: 'other-canton-row', canton: 'ZH', location: 'Zurigo' }),
      observed('added-row', 1, { id: 'added-row' }),
    ];
    const extra = {
      maxJobs: 0,
      maxLinkedJobs: 10,
      maxAddedJobs: 10,
      scopeCanton: 'TI',
      maxOtherCantonJobs: 10,
      isLinkable: () => true,
      altHrefsFor: (candidate: Record<string, unknown>) => [{
        locale: 'fr' as const,
        href: `${BASE}/fr/${SECTION.fr}/${String(candidate.slug)}/`,
      }],
      isNofollow: () => true,
    };
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', extra));
    const expectedAlt = (slug: string) => [{ locale: 'fr', href: `${BASE}/fr/${SECTION.fr}/${slug}/` }];

    expect(model.moreJobs[0]).toMatchObject({ alt: expectedAlt('main-row'), nofollow: true });
    expect(model.addedJobs[0]).toMatchObject({ alt: expectedAlt('added-row'), nofollow: true });
    expect(model.otherCantonJobs[0]).toMatchObject({ alt: expectedAlt('other-canton-row'), nofollow: true });

    const defaults = buildJobRecencyLandingModel(modelOptions([job('default-row', 1)], 'it', {
      maxJobs: 0,
      maxLinkedJobs: 1,
    }));
    expect(defaults.moreJobs[0]).not.toHaveProperty('alt');
    expect(defaults.moreJobs[0]).not.toHaveProperty('nofollow');
  });
});

// A posting the site only OBSERVED: no reported publication date, so the
// freshness lists cannot place it, but `firstSeenAt` says we met it recently.
function observed(slug: string, firstSeenHoursAgo: number, extra: Record<string, unknown> = {}) {
  return {
    slug,
    title: `Titolo ${slug}`,
    company: `Azienda ${slug}`,
    location: 'Lugano',
    canton: 'TI',
    postingDateSource: 'unknown',
    firstSeenAt: hoursAgo(firstSeenHoursAgo),
    ...extra,
  };
}

const ADMIT_ALL = { isLinkable: () => true };

describe('recency hub model: "recently added to the site" (firstSeenAt) is a separate list', () => {
  const hrefOf = (locale: (typeof LOCALES)[number], slug: string) => `${BASE}${PREFIX[locale]}/${SECTION[locale]}/${slug}/`;

  it.each(LOCALES)('%s: lists observed postings from the last 72 hours, newest first, outside the main lists', (locale) => {
    const jobs = [
      job('riportato', 2),
      observed('visto-ieri', 20),
      observed('visto-ora', 1),
      observed('visto-due-giorni', 50),
      observed('visto-da-una-settimana', 24 * 7),
    ];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, locale, { maxJobs: 5, maxLinkedJobs: 10, maxAddedJobs: 10, ...ADMIT_ALL }));
    expect(model.jobs.map((j) => j.slug)).toEqual(['riportato']);
    expect(model.addedJobs.map((j) => j.href)).toEqual([
      hrefOf(locale, 'visto-ora'),
      hrefOf(locale, 'visto-ieri'),
      hrefOf(locale, 'visto-due-giorni'),
    ]);
  });

  it('is off by default (router and older callers keep their model)', () => {
    const model = buildJobRecencyLandingModel(modelOptions([observed('x', 1)], 'it'));
    expect(model.addedJobs).toEqual([]);
  });

  it('never repeats a URL already linked above, cards or compact rows', () => {
    // 'carta' and 'riga' have a reported date in the window AND a recent firstSeenAt.
    const jobs = [
      job('carta', 1, { firstSeenAt: hoursAgo(1) }),
      job('riga', 5, { firstSeenAt: hoursAgo(5) }),
      observed('solo-osservato', 3),
    ];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxJobs: 1, maxLinkedJobs: 10, maxAddedJobs: 10, ...ADMIT_ALL }));
    const main = new Set([...model.jobs.map((j) => j.href), ...model.moreJobs.map((j) => j.href)]);
    expect(main.size).toBe(2);
    expect(model.addedJobs.map((j) => j.href)).toEqual([hrefOf('it', 'solo-osservato')]);
    for (const row of model.addedJobs) expect(main.has(row.href)).toBe(false);
  });

  it('links a canonical URL once even when two observed postings share it', () => {
    const jobs = [observed('uguale', 2, { company: 'A' }), observed('uguale', 9, { company: 'B' })];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxAddedJobs: 10, ...ADMIT_ALL }));
    expect(model.addedJobs).toHaveLength(1);
    expect(model.addedJobs[0].company).toBe('A');
  });

  it('ignores a missing, broken, future or too old firstSeenAt', () => {
    const jobs = [
      { ...observed('senza', 1), firstSeenAt: undefined },
      observed('rotto', 1, { firstSeenAt: 'ieri sera' }),
      observed('futuro', 1, { firstSeenAt: hoursAgo(-2) }),
      observed('vecchio', 73),
      observed('buono', 71),
    ];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxAddedJobs: 10, ...ADMIT_ALL }));
    expect(model.addedJobs.map((j) => j.href)).toEqual([hrefOf('it', 'buono')]);
  });

  it('fails closed: with no admission gate the section stays empty', () => {
    const model = buildJobRecencyLandingModel(modelOptions([observed('ok', 1)], 'it', { maxAddedJobs: 10 }));
    expect(model.addedJobs).toEqual([]);
  });

  it('only links what the admission gate admits', () => {
    const seen: string[] = [];
    const jobs = [observed('ok', 1), observed('noindex', 2)];
    const model = buildJobRecencyLandingModel(modelOptions(jobs, 'it', {
      maxAddedJobs: 10,
      isLinkable: (_j: unknown, href: string) => { seen.push(href); return !href.includes('noindex'); },
    }));
    expect(model.addedJobs.map((j) => j.href)).toEqual([hrefOf('it', 'ok')]);
    expect(seen).toContain(hrefOf('it', 'noindex'));
  });

  it('is capped, and equal moments are ordered by canonical URL whatever the input order', () => {
    const at = hoursAgo(4);
    const jobs = ['c', 'a', 'b', 'd'].map((slug) => observed(slug, 4, { firstSeenAt: at }));
    const forward = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxAddedJobs: 3, ...ADMIT_ALL }));
    const backward = buildJobRecencyLandingModel(modelOptions([...jobs].reverse(), 'it', { maxAddedJobs: 3, ...ADMIT_ALL }));
    expect(forward.addedJobs.map((j) => j.href)).toEqual(['a', 'b', 'c'].map((s) => hrefOf('it', s)));
    expect(backward.addedJobs).toEqual(forward.addedJobs);
  });

  it('with a scope canton the rows of the other cantons go to their own list, under one shared cap', () => {
    const jobs = [
      observed('davos', 1, { canton: 'GR', location: 'Davos' }),
      observed('lugano', 2),
      observed('sion', 3, { canton: 'VS', location: 'Sion' }),
      observed('locarno', 4, { location: 'Locarno' }),
    ];
    const build = (maxAddedJobs: number) => buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxAddedJobs, scopeCanton: 'TI', ...ADMIT_ALL }));
    const model = build(10);
    expect(model.addedJobs.map((j) => j.href)).toEqual(['lugano', 'locarno'].map((s) => hrefOf('it', s)));
    expect(model.addedOtherCantonJobs).toHaveLength(2);
    expect(model.addedOtherCantonJobs.map((j) => j.location)).toEqual(['Davos', 'Sion']);
    // Newest first across both lists: the cap keeps the same postings as before the split.
    const capped = build(3);
    expect([...capped.addedJobs, ...capped.addedOtherCantonJobs].map((j) => j.location).sort()).toEqual(['Davos', 'Lugano', 'Sion']);
    const unscoped = buildJobRecencyLandingModel(modelOptions(jobs, 'it', { maxAddedJobs: 10, ...ADMIT_ALL }));
    expect(unscoped.addedJobs).toHaveLength(4);
    expect(unscoped.addedOtherCantonJobs).toEqual([]);
  });

  it('does not feed the publication surfaces: count, title, description and datePosted are unchanged', () => {
    const base = [job('riportato', 2), job('altro', 10)];
    const withObserved = [...base, observed('visto-1', 1), observed('visto-2', 2)];
    const a = buildJobRecencyLandingModel(modelOptions(base, 'it', { maxAddedJobs: 10, ...ADMIT_ALL }));
    const b = buildJobRecencyLandingModel(modelOptions(withObserved, 'it', { maxAddedJobs: 10, ...ADMIT_ALL }));
    expect(b.addedJobs).toHaveLength(2);
    expect(b.totalJobs).toBe(a.totalJobs);
    expect(b.title).toBe(a.title);
    expect(b.heading).toBe(a.heading);
    expect(b.description).toBe(a.description);
    expect(b.jobs).toEqual(a.jobs);
    expect(b.moreJobs).toEqual(a.moreJobs);
    for (const row of b.addedJobs) expect(Object.keys(row)).not.toContain('datePosted');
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
    expect(html.match(/<style>/g)).toHaveLength(1);
    expect(html.match(/<li><a /g)).toHaveLength(2);
    expect(html).toContain('content-visibility:auto;contain-intrinsic-size:auto 62px');
    expect(html).toContain('.fjr-language-links>a{');
    expect(html).toContain('<ul class="fjr">');
    expect(html).toContain('<h2');
    expect((html.match(/<a /g) || []).length).toBe(2);
  });

  it('renders localized row links with canonical paths and labels, and nofollows the posting link', () => {
    const html = renderRecencyCompactListHtml([{
      ...rows[0],
      nofollow: true,
      alt: [
        { locale: 'fr', href: `${BASE}/fr/${SECTION.fr}/cuistot/` },
        { locale: 'de', href: `${BASE}/de/${SECTION.de}/koch/` },
      ],
    }], 'Tous les postes');

    expect(html).toContain('href="/cerca-lavoro-ticino/cuoco/" rel="nofollow"');
    expect(html).toContain('href="/fr/trouver-emploi-tessin/cuistot/" hreflang="fr"');
    expect(html).toContain('aria-label="Français: Cuoco &amp; pizzaiolo"');
    expect(html).toContain('>FR</a>');
    expect(html).toContain('href="/de/jobs-im-tessin/koch/" hreflang="de"');
    expect(html).toContain('>DE</a>');
    expect(html).toContain('data-has-language-links');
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
  let fixture: ReturnType<typeof createFixture>;
  let cleanupFixture: (() => void) | undefined;

  function createFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recency-hub-links-'));
    cleanupFixture = () => fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    return {
      root,
      writeJobs(jobs: unknown[]) {
        fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(jobs));
      },
    };
  }

  beforeEach(() => {
    fixture = createFixture();
    resetWriteRegistry();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('FAST_BUILD', '');
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', '0');
  });

  afterEach(() => {
    setActiveJobSitemapLocs(null);
    setJobSitemapAllowlist(null);
    resetWriteRegistry();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    const cleanup = cleanupFixture;
    cleanupFixture = undefined;
    cleanup?.();
  });

  const read = (locale: (typeof LOCALES)[number], variantSlug: string) =>
    fs.readFileSync(path.join(fixture.root, 'dist', `${PREFIX[locale]}/${SECTION[locale]}/${variantSlug}/index.html`.replace(/^\//, '')), 'utf8');

  const anchors = (html: string, prefix: string) =>
    [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h.startsWith(prefix));

  const localizedJobHref = (candidate: Record<string, unknown>, locale: (typeof LOCALES)[number]) => {
    const slugByLocale = candidate.slugByLocale as Record<string, unknown> | undefined;
    const localizedSlug = typeof slugByLocale?.[locale] === 'string' ? slugByLocale[locale] : candidate.slug;
    return `${BASE}${PREFIX[locale]}/${SECTION[locale]}/${String(localizedSlug)}/`;
  };

  const freshCohortJobs = () => [
    ...Array.from({ length: 32 }, (_, index) => job(`riempitivo-${index}`, index + 1, { id: `riempitivo-${index}` })),
    job('fresh-in-group', 70, {
      id: 'job-1',
      slugByLocale: { it: 'fresh-in-group', en: 'fresh-role', de: 'frische-stelle', fr: 'offre-fraiche' },
    }),
    job('fresh-holdout', 71, {
      id: 'svar-spitalverbund-ar-07411f3f4838',
      slugByLocale: { it: 'fresh-holdout', en: 'holdout-role', de: 'holdout-stelle', fr: 'offre-holdout' },
    }),
  ];

  const compactSection = (html: string, marker: string) => {
    const markerAt = html.indexOf(marker);
    if (markerAt < 0) return '';
    const start = html.lastIndexOf('<section', markerAt);
    const end = html.indexOf('</section>', markerAt);
    return start < 0 || end < 0 ? '' : html.slice(start, end + '</section>'.length);
  };

  const compactRowForSlug = (section: string, slug: string) =>
    [...section.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)]
      .map((match) => match[0])
      .find((row) => row.includes(`/${slug}/`)) ?? '';

  it('links each hub title to the other three locale variants', async () => {
    fixture.writeJobs([]);
    setActiveJobSitemapLocs(null);
    setJobSitemapAllowlist(null);
    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const languageNames = { it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français' } as const;
    for (const locale of LOCALES) {
      for (const variant of ['last-3-days', 'since-yesterday'] as const) {
        const html = read(locale, JOB_RECENCY_LANDING_SLUGS[variant][locale]);
        const nav = /<nav data-recency-locale-links[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
        expect(nav, `${variant} ${locale}`).not.toBe('');
        expect(nav.match(/<a data-recency-locale-link\b/g) ?? [], `${variant} ${locale}`).toHaveLength(3);
        expect(html.indexOf('<h1')).toBeLessThan(html.indexOf('data-recency-locale-links'));
        for (const otherLocale of LOCALES.filter((candidate) => candidate !== locale)) {
          const href = variant === 'last-3-days'
            ? recencyHubPath(otherLocale)
            : `${PREFIX[otherLocale]}/${SECTION[otherLocale]}/${JOB_RECENCY_LANDING_SLUGS[variant][otherLocale]}/`;
          expect(nav, `${variant} ${locale} -> ${otherLocale}`).toContain(`href="${href}" hreflang="${otherLocale}"`);
          expect(nav, `${variant} ${locale} -> ${otherLocale}`).toContain(`>${languageNames[otherLocale]}</a>`);
        }
        expect(nav).not.toContain(`hreflang="${locale}"`);
      }
    }
  });

  it.each(LOCALES)('%s: the hub HTML links every admitted window job and none of the others', async (locale) => {
    // 40 admitted jobs inside the window (more than the 30 rich cards), one
    // not admitted (noindex), one outside the window.
    const admitted = Array.from({ length: 40 }, (_, i) => job(`attivo-${i}`, i + 1));
    const jobs = [...admitted, job('non-indicizzabile', 0.5), job('scaduto-da-giorni', 200)];
    fixture.writeJobs(jobs);
    setActiveJobSitemapLocs(new Set(admitted.map((j) => `${BASE}${PREFIX[locale]}/${SECTION[locale]}/${j.slug}/`)));
    // The registry holds only this locale's URLs: the other three hubs of the
    // run are empty-state pages, and only this locale's hub is asserted.

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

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

  it.each(['0', '80', '100'] as const)('%s percent renders the correct fresh cohort and nofollow behavior', async (percent) => {
    const jobs = freshCohortJobs();
    const [fresh, holdout] = jobs.slice(-2);
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', percent);
    fixture.writeJobs(jobs);
    setActiveJobSitemapLocs(new Set(jobs.flatMap((candidate) => LOCALES.map((locale) => localizedJobHref(candidate, locale)))));
    setJobSitemapAllowlist(new Set([fresh, holdout].flatMap((candidate) =>
      (['fr', 'de', 'en'] as const).map((locale) => localizedJobHref(candidate, locale)),
    )));

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const itHtml = read('it', 'ultimi-3-giorni');
    const itSection = compactSection(itHtml, 'data-recency-all-jobs');
    const freshRow = compactRowForSlug(itSection, 'fresh-in-group');
    const holdoutRow = compactRowForSlug(itSection, 'fresh-holdout');
    expect(freshRow).not.toBe('');
    expect(holdoutRow).not.toBe('');
    expect(freshRow.match(/hreflang="(?:fr|de|en)"/g) ?? []).toHaveLength(percent === '0' ? 0 : 3);
    expect(holdoutRow.match(/hreflang="(?:fr|de|en)"/g) ?? []).toHaveLength(percent === '100' ? 3 : 0);

    const frHtml = read('fr', 'derniers-3-jours');
    const frSection = compactSection(frHtml, 'data-recency-all-jobs');
    const frHoldoutRow = compactRowForSlug(frSection, 'offre-holdout');
    expect(frHoldoutRow).not.toBe('');
    expect(frHoldoutRow.includes('rel="nofollow"')).toBe(percent === '80');
  });

  it('uses the full locale allowlist when the active build registry only contains Italian', async () => {
    const jobs = freshCohortJobs();
    const [fresh] = jobs.slice(-2);
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', '80');
    fixture.writeJobs(jobs);
    setActiveJobSitemapLocs(new Set(jobs.map((candidate) => localizedJobHref(candidate, 'it'))));
    setJobSitemapAllowlist(new Set([
      localizedJobHref(fresh, 'fr'),
      localizedJobHref(fresh, 'de'),
    ]));

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const html = read('it', 'ultimi-3-giorni');
    const section = compactSection(html, 'data-recency-all-jobs');
    const row = compactRowForSlug(section, 'fresh-in-group');
    expect(row).toContain('hreflang="fr"');
    expect(row).toContain('hreflang="de"');
    expect(row).not.toContain('hreflang="en"');
  });

  it('fails closed for fresh-language links while the full sitemap allowlist is null', async () => {
    const jobs = freshCohortJobs();
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', '80');
    fixture.writeJobs(jobs);
    setActiveJobSitemapLocs(new Set(jobs.map((candidate) => localizedJobHref(candidate, 'it'))));
    setJobSitemapAllowlist(null);

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const html = read('it', 'ultimi-3-giorni');
    const section = compactSection(html, 'data-recency-all-jobs');
    const row = compactRowForSlug(section, 'fresh-in-group');
    expect(row).not.toContain('data-recency-row-language-links');
    expect(row).not.toContain('hreflang=');
  });

  it('keeps the capped link allocation when a SECO agency and direct employer cross the card boundary', async () => {
    const agency = 'Alpe Quarzo SA';
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - 1);
    const jobs = Array.from({ length: 3001 }, (_, index) =>
      job(`cap-${index}`, 1, {
        id: `job-${index}`,
        company: index === 29 ? agency : 'Falegnameria Betulla',
        datePosted: new Date(date.getTime() + 3001 - index).toISOString(),
      }),
    );
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', '100');
    vi.stubEnv('PROSPECTOR_DATA_ROOT', path.join(fixture.root, 'data'));
    vi.resetModules();
    const fresh = await import('../build-plugins/jobRecencyPagesPlugin');
    const signals = await import('../build-plugins/shared/buildSignals');
    const registry = await import('../build-plugins/sharedWriteRegistry');
    fixture.writeJobs(jobs);
    signals.setActiveJobSitemapLocs(new Set(jobs.map((candidate) => localizedJobHref(candidate, 'it'))));
    signals.setJobSitemapAllowlist(new Set(jobs.flatMap((candidate) =>
      (['fr', 'de', 'en'] as const).map((locale) => localizedJobHref(candidate, locale)),
    )));
    const render = async () => {
      registry.reset();
      await (fresh.jobRecencyPagesPlugin(fixture.root) as unknown as {
        closeBundle(this: unknown): Promise<void>;
      }).closeBundle.call({});
      return read('it', 'ultimi-3-giorni');
    };
    const cards = (html: string) =>
      [...html.matchAll(/<a href="([^"]+)" class="jc-link"/g)].map((match) => match[1]);
    const languageLinks = (html: string) =>
      [...html.matchAll(/<a href="([^"]+)" hreflang="(?:fr|de|en)"/g)].map((match) => match[1]).sort();

    try {
      const missingRegistry = await render();
      expect(cards(missingRegistry)).toHaveLength(30);
      expect(cards(missingRegistry).at(-1)).toBe('/cerca-lavoro-ticino/cap-29/');
      const missingCompact = compactSection(missingRegistry, 'data-recency-all-jobs');
      expect(compactRowForSlug(missingCompact, 'cap-30')).toContain('hreflang="fr"');
      expect(languageLinks(missingRegistry)).toHaveLength(6000);

      fs.writeFileSync(path.join(fixture.root, 'data/seco-staffing-registry.json'),
        JSON.stringify({ agencies: [{ name: agency }] }));
      const classified = await render();
      expect(cards(classified)).toHaveLength(30);
      expect(cards(classified).at(-1)).toBe('/cerca-lavoro-ticino/cap-30/');
      const classifiedCompact = compactSection(classified, 'data-recency-all-jobs');
      const demoted = compactRowForSlug(classifiedCompact, 'cap-29');
      expect(demoted).toContain('/cap-29/');
      expect(demoted).not.toContain('hreflang=');
      expect(classified.split('data-recency-all-jobs')[0]).toContain('/fr/trouver-emploi-tessin/cap-30/" hreflang="fr"');
      expect(languageLinks(classified)).toEqual(languageLinks(missingRegistry));
      expect(classifiedCompact.match(/<li\b/g)).toHaveLength(2970);
      expect(classified).not.toContain('/cap-3000/');
    } finally {
      signals.setActiveJobSitemapLocs(null);
      signals.setJobSitemapAllowlist(null);
      registry.reset();
    }
  });

  it('preserves nofollow on a French holdout promoted from the compact list at 80 percent', async () => {
    const agency = 'Alpe Quarzo SA';
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - 1);
    const jobs = Array.from({ length: 31 }, (_, index) =>
      job(`fr-boundary-${index}`, 1, {
        id: index === 30 ? 'svar-spitalverbund-ar-07411f3f4838' : `fr-boundary-${index}`,
        company: index === 29 ? agency : 'Falegnameria Betulla',
        datePosted: new Date(date.getTime() + 31 - index).toISOString(),
      }),
    );
    vi.stubEnv('JOB_FRESH_LINKS_PERCENT', '80');
    vi.stubEnv('PROSPECTOR_DATA_ROOT', path.join(fixture.root, 'data'));
    vi.resetModules();
    const fresh = await import('../build-plugins/jobRecencyPagesPlugin');
    const registry = await import('../build-plugins/sharedWriteRegistry');
    fixture.writeJobs(jobs);
    const render = async () => {
      registry.reset();
      await (fresh.jobRecencyPagesPlugin(fixture.root) as unknown as {
        closeBundle(this: unknown): Promise<void>;
      }).closeBundle.call({});
      return read('fr', 'derniers-3-jours');
    };
    const holdoutHref = '/fr/trouver-emploi-tessin/fr-boundary-30/';
    try {
      const original = await render();
      expect(original).toContain('<a href="/fr/trouver-emploi-tessin/fr-boundary-29/" class="jc-link"');
      expect(compactRowForSlug(compactSection(original, 'data-recency-all-jobs'), 'fr-boundary-30'))
        .toContain(`<a href="${holdoutHref}" rel="nofollow">`);

      fs.writeFileSync(path.join(fixture.root, 'data/seco-staffing-registry.json'),
        JSON.stringify({ agencies: [{ name: agency }] }));
      const classified = await render();
      expect(classified).toContain(`<a href="${holdoutHref}" class="jc-link" rel="nofollow">`);
      const compact = compactSection(classified, 'data-recency-all-jobs');
      expect(compactRowForSlug(compact, 'fr-boundary-29')).toContain('/fr-boundary-29/');
      expect(compact).not.toContain(holdoutHref);
    } finally {
      registry.reset();
    }
  });

  it('derives title, counts, cards and ItemList from live stable-ID route owners', async () => {
    const staleDuplicate = job('expired-stale-route', 1, {
      id: 'expired-shared-id',
      title: 'Expired stale title',
      expiredAt: hoursAgo(2),
    });
    const liveSurvivor = job('expired-live-survivor', 4, {
      id: 'expired-shared-id',
      title: 'Live survivor title',
    });
    const retiredDuplicate = job('retired-stale-route', 1, {
      id: 'retired-shared-id',
      title: 'Retired stale title',
      url: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
    });
    const retiredSurvivor = job('retired-live-survivor', 4, {
      id: 'retired-shared-id',
      title: 'Retired live survivor title',
    });
    const olderLiveDuplicate = job('duplicate-older-route', 20, {
      id: 'active-shared-id',
      title: 'Older duplicate title',
    });
    const newerLiveWinner = job('duplicate-newer-route', 2, {
      id: 'active-shared-id',
      title: 'Newer winner title',
    });
    const collisionDate = hoursAgo(2);
    const canonicalRouteOwner = job('canonical-route-collision', 2, {
      id: 'a-route-owner',
      title: 'Z route owner title',
      datePosted: collisionDate,
    });
    const canonicalRouteLoser = job('canonical-route-collision', 2, {
      id: 'z-route-loser',
      title: 'A route loser title',
      datePosted: collisionDate,
    });
    const legacyExpired = job('legacy-expired-route', 3, {
      id: 'legacy-expired-id',
      title: 'Legacy expired title',
      expired: true,
    });
    const uniqueLive = job('unique-live-route', 5, {
      id: 'unique-live-id',
      title: 'Unique live title',
    });
    const candidates = [
      staleDuplicate,
      liveSurvivor,
      retiredDuplicate,
      retiredSurvivor,
      olderLiveDuplicate,
      newerLiveWinner,
      canonicalRouteOwner,
      canonicalRouteLoser,
      legacyExpired,
      uniqueLive,
    ];
    fixture.writeJobs(candidates);
    setActiveJobSitemapLocs(new Set(candidates.map((candidate) =>
      `${BASE}/cerca-lavoro-ticino/${candidate.slug}/`)));

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const html = read('it', 'ultimi-3-giorni');
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toContain('5 nuove');
    expect(/<meta name="description" content="([^"]+)"/.exec(html)?.[1]).toContain('5 nuove offerte');
    expect(html).toContain('Offerte di lavoro in Ticino negli ultimi 3 giorni (5)');
    expect(html).toContain('>5</div>');
    expect(html).toContain('Live survivor title');
    expect(html).toContain('Retired live survivor title');
    expect(html).toContain('Newer winner title');
    expect(html).toContain('Z route owner title');
    expect(html).toContain('Unique live title');
    expect(html).not.toContain('Expired stale title');
    expect(html).not.toContain('Retired stale title');
    expect(html).not.toContain('Older duplicate title');
    expect(html).not.toContain('A route loser title');
    expect(html).not.toContain('Legacy expired title');
    expect(html).not.toContain('/expired-stale-route/');
    expect(html).not.toContain('/retired-stale-route/');
    expect(html).not.toContain('/duplicate-older-route/');
    expect(html).not.toContain('/legacy-expired-route/');

    const itemListJson = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match): unknown => JSON.parse(match[1]!))
      .find((entry): entry is Record<string, unknown> => isRecord(entry) && entry['@type'] === 'ItemList');
    expect(itemListJson?.numberOfItems).toBe(5);
    expect(itemListJson?.itemListElement).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: `${BASE}/cerca-lavoro-ticino/duplicate-newer-route/` }),
      expect.objectContaining({ url: `${BASE}/cerca-lavoro-ticino/canonical-route-collision/` }),
      expect.objectContaining({ url: `${BASE}/cerca-lavoro-ticino/expired-live-survivor/` }),
      expect.objectContaining({ url: `${BASE}/cerca-lavoro-ticino/retired-live-survivor/` }),
      expect.objectContaining({ url: `${BASE}/cerca-lavoro-ticino/unique-live-route/` }),
    ]));
  });

  it.each(LOCALES)('%s: the hub renders a separate "added to the site" section, gated, deduplicated and kept out of JSON-LD', async (locale) => {
    const reported = Array.from({ length: 3 }, (_, i) => job(`riportato-${i}`, i + 1, { firstSeenAt: hoursAgo(i + 1) }));
    const seen = [observed('visto-ok', 2), observed('visto-noindex', 3), observed('visto-vecchio', 100)];
    fixture.writeJobs([...reported, ...seen]);
    setActiveJobSitemapLocs(new Set(
      [...reported, seen[0]].map((j) => `${BASE}${PREFIX[locale]}/${SECTION[locale]}/${j.slug}/`),
    ));

    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});

    const variantSlug = locale === 'it' ? 'ultimi-3-giorni' : { en: 'last-3-days', de: 'letzte-3-tage', fr: 'derniers-3-jours' }[locale];
    const html = read(locale, variantSlug);
    const section = /<section[^>]*data-recency-added-jobs[^>]*>[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
    const heading = { it: 'Aggiunti di recente sul sito', en: 'Recently added to the site', de: 'Kürzlich zur Website hinzugefügt', fr: 'Récemment ajoutées sur le site' }[locale];
    expect(section).toContain(heading);
    expect(section).toContain(`${PREFIX[locale]}/${SECTION[locale]}/visto-ok/`);
    // Not admitted, too old, and already linked above: none in the section.
    expect(section).not.toContain('visto-noindex');
    expect(section).not.toContain('visto-vecchio');
    expect(section).not.toContain('riportato-');
    expect((section.match(/<a /g) || []).length).toBe(1);
    // "Added", never "published": the heading does not claim a publication.
    expect(/<h2[^>]*>([^<]*)<\/h2>/.exec(section)?.[1]).not.toMatch(/pubblicat|published|veröffentlicht|publiée/i);
    // The observed posting stays out of the structured data.
    const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
    expect(jsonLd).not.toContain('visto-ok');
  });

  it.each(LOCALES)('%s: a posting added outside Ticino is listed after the Ticino ones, under its own heading', async (locale) => {
    const seen = [observed('visto-coira', 1, { canton: 'GR', location: 'Chur' }), observed('visto-lugano', 2)];
    fixture.writeJobs([job('riportato', 1), ...seen]);
    setActiveJobSitemapLocs({ has: () => true } as unknown as Set<string>);
    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    const variantSlug = locale === 'it' ? 'ultimi-3-giorni' : { en: 'last-3-days', de: 'letzte-3-tage', fr: 'derniers-3-jours' }[locale];
    const html = read(locale, variantSlug);
    const section = (marker: string) => new RegExp(`<section[^>]*${marker}[^>]*>[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
    const ticino = section('data-recency-added-jobs');
    const others = section('data-recency-added-other-cantons');
    expect(ticino).toContain('visto-lugano');
    expect(ticino).not.toContain('visto-coira');
    expect(others).toContain('visto-coira');
    expect(others).toContain({ it: 'Aggiunti di recente in altri cantoni', en: 'Recently added in other cantons', de: 'Kürzlich in anderen Kantonen hinzugefügt', fr: 'Récemment ajoutées dans d’autres cantons' }[locale]);
    expect(html.indexOf(ticino)).toBeLessThan(html.indexOf(others));
  });

  it('with no registry (no admission gate) no first-seen posting is linked from any hub', async () => {
    fixture.writeJobs([job('uno', 1), observed('visto-senza-registro', 2)]);
    setActiveJobSitemapLocs(null);
    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    for (const locale of LOCALES) {
      const variantSlug = locale === 'it' ? 'ultimi-3-giorni' : { en: 'last-3-days', de: 'letzte-3-tage', fr: 'derniers-3-jours' }[locale];
      const html = read(locale, variantSlug);
      expect(html, locale).not.toContain('data-recency-added-jobs');
      expect(html, locale).not.toContain('visto-senza-registro');
    }
  });

  it('a locale this build does not render (shouldEmitLocale false) never links a first-seen href absent from the registry', async () => {
    // BUILD_LOCALE is read once at module load: re-import the chain fresh.
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'it');
    const fresh = await import('../build-plugins/jobRecencyPagesPlugin');
    const signals = await import('../build-plugins/shared/buildSignals');
    const registry = await import('../build-plugins/sharedWriteRegistry');
    registry.reset();
    fixture.writeJobs([observed('visto-ok', 1), observed('visto-fuori-registro', 2)]);
    // The registry lists the Italian URL of 'visto-ok' only.
    signals.setActiveJobSitemapLocs(new Set([`${BASE}/cerca-lavoro-ticino/visto-ok/`]));
    try {
      await (fresh.jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    } finally {
      signals.setActiveJobSitemapLocs(null);
      registry.reset();
    }
    const itHub = fs.readFileSync(path.join(fixture.root, 'dist/cerca-lavoro-ticino/ultimi-3-giorni/index.html'), 'utf8');
    expect(itHub).toContain('/cerca-lavoro-ticino/visto-ok/');
    expect(itHub).not.toContain('visto-fuori-registro');
    // Locales the shard does not render: whatever was written has no anchor for either href.
    for (const [locale, variantSlug] of [['en', 'last-3-days'], ['de', 'letzte-3-tage'], ['fr', 'derniers-3-jours']] as const) {
      const file = path.join(fixture.root, 'dist', `${PREFIX[locale]}/${SECTION[locale]}/${variantSlug}/index.html`.replace(/^\//, ''));
      if (!fs.existsSync(file)) continue;
      const html = fs.readFileSync(file, 'utf8');
      expect(html, locale).not.toContain('visto-fuori-registro');
      expect(html, locale).not.toContain('data-recency-added-jobs');
    }
  });

  it('with no recently added posting the section is not emitted', async () => {
    fixture.writeJobs([job('uno', 1)]);
    setActiveJobSitemapLocs(null);
    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    expect(read('it', 'ultimi-3-giorni')).not.toContain('data-recency-added-jobs');
  });

  it('with no registry (FAST_BUILD / no jobs producer) the live route-owner window remains available', async () => {
    fixture.writeJobs([job('uno', 1), job('due', 2)]);
    setActiveJobSitemapLocs(null);
    await (jobRecencyPagesPlugin(fixture.root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
    const html = read('it', 'ultimi-3-giorni');
    expect(html).toContain('/cerca-lavoro-ticino/uno/');
    expect(html).toContain('/cerca-lavoro-ticino/due/');
  });
});

describe('recency hub model: main list is scoped to the canton of the hub', () => {
  const mixed = () => [
    job('ti-1', 1),
    job('ti-2', 5),
    job('zh-1', 2, { canton: 'ZH', location: 'Zurigo' }),
    job('ge-1', 3, { canton: 'GE', location: 'Ginevra' }),
    job('ti-vecchio', 90),
  ];

  it.each(LOCALES)('%s: count, cards and compact list hold only Ticino; others are linked separately', (locale) => {
    const model = buildJobRecencyLandingModel(modelOptions(mixed(), locale, {
      maxJobs: 1, maxLinkedJobs: 10, scopeCanton: 'TI', maxOtherCantonJobs: 10,
    }));
    expect(model.totalJobs).toBe(2);
    expect(model.heading).toContain('(2)');
    expect(model.title).toContain('2');
    const main = [...model.jobs, ...model.moreJobs];
    expect(main.map((j) => j.href)).toEqual([
      `${BASE}${PREFIX[locale]}/${SECTION[locale]}/ti-1/`,
      `${BASE}${PREFIX[locale]}/${SECTION[locale]}/ti-2/`,
    ]);
    expect(model.jobs.every((j) => j.canton === 'TI')).toBe(true);
    // Other cantons keep their own canton section in the URL.
    expect(model.otherCantonJobs.map((j) => j.href.split('/').filter(Boolean).pop())).toEqual(['zh-1', 'ge-1']);
    expect(model.otherCantonJobs.every((j) => !j.href.includes(`/${SECTION[locale]}/`))).toBe(true);
  });

  it('every href linked without scoping is still linked with scoping (no link lost)', () => {
    const hrefs = (m: ReturnType<typeof buildJobRecencyLandingModel>) =>
      [...m.jobs, ...m.moreJobs, ...m.otherCantonJobs].map((j) => j.href).sort();
    const before = buildJobRecencyLandingModel(modelOptions(mixed(), 'it', { maxJobs: 2, maxLinkedJobs: 10 }));
    const after = buildJobRecencyLandingModel(modelOptions(mixed(), 'it', {
      maxJobs: 2, maxLinkedJobs: 10, scopeCanton: 'TI', maxOtherCantonJobs: 10,
    }));
    expect(before.totalJobs).toBe(4);
    expect(hrefs(after)).toEqual(hrefs(before));
  });

  it('without scopeCanton nothing changes (router/legacy callers)', () => {
    const model = buildJobRecencyLandingModel(modelOptions(mixed(), 'it', { maxJobs: 10 }));
    expect(model.totalJobs).toBe(4);
    expect(model.otherCantonJobs).toEqual([]);
  });
});

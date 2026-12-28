import { buildJobDemand } from '../scripts/lib/indexing-jobs-demand.mjs';
// @vitest-environment node
/**
 * Google Indexing API job planner: what gets notified, in which order, and
 * what is never sent (non-job pages, live pages as URL_DELETED, over budget).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'parse5';
import { ASCII_NAMED_REFS } from '../scripts/lib/html-ascii-named-refs.mjs';
import {
  quotaDayKey,
  isJobDetailCandidate,
  parseSitemapUrlset,
  parseJobSitemapIndex,
  createLedger,
  loadLedger,
  observeSitemap,
  applyGooglebotReads,
  planSubmissions,
  buildJobGroups,
  urlLocale,
  NEW_JOB_DAYS,
  PRIORITY_RESERVE_SHARE,
  recordOutcome,
  recordNotification,
  reserveQuota,
  judgeLive,
  newJobValueGroup,
  hasRobotsNoindex,
  decodeHtmlText,
  spentOn,
  backlogRank,
  countDedupSkipped,
  GONE_FORGET_DAYS,
  PRIORITY_RESUBMIT_DAYS,
} from '../scripts/lib/indexing-jobs-planner.mjs';
import {
  parseArgs,
  runBudgetFor,
  googlebotReadWindow,
  runLiveChecks,
  formatRunReport,
  LIVE_CHECK_CONCURRENCY,
  DAILY_BUDGET,
} from '../scripts/submit-google-indexing-jobs.js';
import { DEFAULT_DAILY_QUOTA } from '../scripts/lib/indexing-api-quota.mjs';
import { FRESH_LINKS_SALT, NOTIFY_SALT, linkBucket } from '../build-plugins/shared/freshLinksExperiment.mjs';

const S = 'https://frontaliereticino.ch';
const testDay = '2026-10-24';
const job = (p: string) => `${S}${p}`;

const NOINDEX_TRUE = [
  '<meta name=robots content=noindex,follow>',
  '<meta name="robots" content="noindex, nofollow">',
  "<meta name='robots' content='noindex'>",
  '<meta content=noindex,follow name=robots>',
  '<meta content="index, noindex" name="robots"/>',
  '<meta name=googlebot content=none>',
  '<meta name=robots content="no&#105;ndex,follow">',
  '<meta name="robots" content="&#x6e;oindex">',
  '<meta name=robots content="index,&#32;noindex">',
  // The closing `;` is optional for numeric references: browsers and Googlebot decode these.
  '<meta name=robots content="no&#105ndex,follow">',
  '<meta name=robots content="&#x6eoindex">',
  '<meta name=robots content="index,&#32noindex">',
  '<!-- note --><meta name=robots content=noindex>',
  '<script>x</script><meta name=robots content=noindex>',
  '<!DOCTYPE html><meta name=robots content=noindex>',
  '<template></template><meta name=robots content=noindex>',
  '<noscript></noscript><meta name=robots content=noindex>',
  '<meta name=robots data-x="a>b" content=noindex>',
  // `&NewLine;` is a valid named reference (ASCII value): the token is still noindex.
  '<meta name=robots content="noindex&NewLine;">',
  '<meta name=robots content="index&comma;noindex">',
  '<meta name=robots content="index&Tab;noindex">',
  // Unquoted values end only at ASCII whitespace or `>`.
  '<meta name=robots content=noindex data-x=a>',
  '<meta name=ROBOTS content=NOINDEX>',
];
const NOINDEX_FALSE = [
  // Entity-encoded quotes are not attribute delimiters: an HTML parser reads
  // the unquoted value `"robots"` (quotes included), so neither a browser nor
  // Googlebot sees a robots meta here. Calling it noindex would let a 200
  // page count as a verified URL_DELETED.
  '<meta name=&quot;robots&quot; content=&quot;noindex&quot;>',
  '<meta name=robots content="&#105ndex,follow">',
  // Only real elements count: comments and raw-text/RCDATA contents are not markup.
  '<!-- <meta name=robots content=noindex> -->',
  '<!-- <meta name=robots content=noindex>',
  '<body><noscript><meta name=robots content=noindex></noscript><plaintext><meta name=robots content=noindex>',
  '<template><meta name=robots content=noindex></template>',
  '<template><template></template><meta name=robots content=noindex></template>',
  '<select><meta name=robots content=noindex></select>',
  '<plaintext></plaintext><meta name=robots content=noindex>',
  '<?x <meta name=robots content=noindex>',
  '<![CDATA[ <meta name=robots content=noindex> ]]>',
  '</ <meta name=robots content=noindex>',
  "<script>var s='<meta name=robots content=noindex>'</script>",
  '<title><meta name=robots content=noindex></title>',
  '<textarea><meta name=robots content=noindex></textarea>',
  // `&nbspnoindex` has no `;` and an alphanumeric follows: it stays literal text, not a separator.
  '<meta name=robots content="index,&nbspnoindex">',
  '<meta name="robots" content="index, follow, max-snippet:-1">',
  '<meta name=robots content=index,follow,max-snippet:-1,max-image-preview:large>',
  '<meta name=description content="noindex tips">',
  '<meta name=robots content="index,follow"><meta property=og:title content=noindex>',
  // An unquoted value keeps its trailing slash: the directive is `noindex/`, not `noindex`.
  '<meta name=robots content=noindex/>',
  // Directives split on ASCII whitespace only; non-ASCII characters belong to the token.
  '<meta name=robots content="noindex\u00a0">',
  '<meta name=robots content="no\u212Aindex">',
  '<meta name=robots content="index,&nbsp;noindex">',
  // A legacy name without `;` followed by an alphanumeric or `=` stays literal.
  '<meta name=robots content="index,&ampnoindex">',
  '<meta name=robots content="index&lt=noindex">',
  '<meta name=robots content="&amp;noindex">',
  // After a frameset every meta start tag is ignored (and an earlier body may be dropped): nothing is counted.
  '<frameset><meta name=robots content=noindex>',
  // `</script>` inside a double-escaped script section does not close the element.
  '<script><!--<script></script><meta name=robots content=noindex></script>',
];

describe('quotaDayKey', () => {
  it('uses the Pacific calendar day, which is when the quota resets', () => {
    // 06:10 UTC on the 24th is still the 23rd in Los Angeles (PDT, UTC-7).
    expect(quotaDayKey(new Date('2026-10-24T06:10:00Z'))).toBe('2026-10-23');
    expect(quotaDayKey(new Date('2026-10-24T07:10:00Z'))).toBe('2026-10-24');
  });
});

describe('isJobDetailCandidate', () => {
  it('accepts one slug below a canton job-board section, in every locale', () => {
    expect(isJobDetailCandidate(job('/cerca-lavoro-ticino/farmacista-chiasso-farmacia/'))).toBe(true);
    expect(isJobDetailCandidate(job('/en/find-jobs-zurich/nurse-see-spital/'))).toBe(true);
    expect(isJobDetailCandidate(job('/de/jobs-im-tessin/apotheker-x/'))).toBe(true);
  });
  it('rejects listings, pagination, company hubs, foreign hosts and query strings', () => {
    expect(isJobDetailCandidate(job('/cerca-lavoro-ticino/'))).toBe(false);
    expect(isJobDetailCandidate(job('/cerca-lavoro-zugo/pagina-16/'))).toBe(false);
    expect(isJobDetailCandidate(job('/cerca-lavoro-ticino/azienda-corner-banca/'))).toBe(false);
    expect(isJobDetailCandidate('https://example.com/cerca-lavoro-ticino/x/')).toBe(false);
    expect(isJobDetailCandidate(job('/cerca-lavoro-ticino/x/?a=1'))).toBe(false);
    expect(isJobDetailCandidate(job('/cerca-lavoro-ticino/x'))).toBe(false);
  });
});

describe('sitemap parsing', () => {
  it('reads loc + date-only lastmod and decodes entities', () => {
    const xml = `<urlset><url><loc>${S}/cerca-lavoro-ticino/a-&amp;-b/</loc><lastmod>2026-10-20T10:00:00Z</lastmod></url>
      <url><loc>${S}/cerca-lavoro-ticino/c/</loc></url></urlset>`;
    expect(parseSitemapUrlset(xml)).toEqual([
      { loc: `${S}/cerca-lavoro-ticino/a-&-b/`, lastmod: '2026-10-20' },
      { loc: `${S}/cerca-lavoro-ticino/c/`, lastmod: null },
    ]);
  });
  it('keeps the job sitemap family from the index, never the expired one', () => {
    const idx = ['sitemap-blog.xml', 'sitemap-jobs.xml', 'sitemap-jobs-ticino.xml', 'sitemap-jobs-expired.xml', 'sitemap-jobs-expired-001.xml', 'sitemap-job-market.xml']
      .map((f) => `<sitemap><loc>${S}/${f}</loc></sitemap>`).join('');
    expect(parseJobSitemapIndex(idx)).toEqual([`${S}/sitemap-jobs.xml`, `${S}/sitemap-jobs-ticino.xml`]);
  });
});

describe('ledger', () => {
  it('starts from zero only when no ledger exists', () => {
    expect(loadLedger(null, '2026-10-24')).toEqual(createLedger('2026-10-24'));
  });

  it('rejects anything that would forget the spent quota', () => {
    const valid = createLedger('2026-10-24');
    expect(loadLedger('not json', '2026-10-24')).toBeNull();
    expect(loadLedger('', '2026-10-24')).toBeNull();
    expect(loadLedger(JSON.stringify({ ...valid, version: 999 }), '2026-10-24')).toBeNull();
    expect(loadLedger(JSON.stringify({ ...valid, days: undefined }), '2026-10-24')).toBeNull();
    expect(loadLedger(JSON.stringify({ ...valid, days: ['1999'] }), '2026-10-24')).toBeNull();
    expect(loadLedger(JSON.stringify({ ...valid, days: { '2026-10-24': 'many' } }), '2026-10-24')).toBeNull();
    expect(loadLedger(JSON.stringify({ ...valid, days: { '2026-10-24': -1 } }), '2026-10-24')).toBeNull();
  });

  it('accepts ledgers written before notifications existed', () => {
    const { notifications: _omitted, ...legacy } = createLedger('2026-10-24');
    expect(loadLedger(JSON.stringify(legacy), '2026-10-24')?.notifications).toEqual({});
  });

  it('marks URLs that left the sitemaps and forgets them after the retention window', () => {
    const l = createLedger('2026-10-01');
    observeSitemap(l, [{ loc: job('/cerca-lavoro-ticino/a/'), lastmod: null }], '2026-10-01');
    observeSitemap(l, [], '2026-10-02');
    expect(l.urls[job('/cerca-lavoro-ticino/a/')].gone).toBe('2026-10-02');
    const later = new Date(Date.parse('2026-10-02') + (GONE_FORGET_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
    observeSitemap(l, [], later);
    expect(l.urls[job('/cerca-lavoro-ticino/a/')]).toBeUndefined();
  });

  it('the daily quota is the one Google grants (200), not the 2,000 once requested', () => {
    // 2026-11-03 → 2026-11-09: every run stopped on 429 after ~200 publishes.
    expect(DEFAULT_DAILY_QUOTA).toBe(200);
    expect(DAILY_BUDGET).toBe(200);
  });

  it('shares the daily quota between job and article callers', () => {
    const l = createLedger(testDay);
    l.days[testDay] = DAILY_BUDGET - 40; // job publishes already accounted for.
    const articleUrls = Array.from({ length: 40 }, (_, i) => `${S}/articoli-frontaliere/article-${i}/`);

    for (const url of articleUrls) {
      expect(reserveQuota(l, testDay)).toBe(true);
      recordNotification(l, { url, source: 'article' }, { ok: true, status: 200 }, testDay);
    }

    expect(spentOn(l, testDay)).toBe(DAILY_BUDGET);
    expect(reserveQuota(l, testDay)).toBe(false);
    expect(Object.keys(l.notifications)).toHaveLength(40);
    expect(l.notifications[articleUrls[0]]).toMatchObject({ source: 'article', sent: testDay });
  });
});

describe('bounded live-check queue', () => {
  it('handles 2,000 timeout-equivalent checks without serial execution', async () => {
    let active = 0;
    let peak = 0;
    const plan = Array.from({ length: 2_000 }, (_, i) => ({
      url: `${S}/cerca-lavoro-ticino/job-${i}/`,
      type: 'URL_UPDATED' as const,
    }));
    const started = Date.now();
    const results = await runLiveChecks(plan, {
      concurrency: LIVE_CHECK_CONCURRENCY,
      check: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return 'transient' as const;
      },
    });

    expect(results).toHaveLength(2_000);
    expect(results.every(({ verdict }) => verdict === 'transient')).toBe(true);
    expect(peak).toBeLessThanOrEqual(LIVE_CHECK_CONCURRENCY);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);
});

describe('planSubmissions', () => {
  const day0 = '2026-10-24';
  const seeded = () => {
    const l = createLedger(day0);
    observeSitemap(l, [
      { loc: job('/cerca-lavoro-zurigo/old-zh/'), lastmod: null },
      { loc: job('/en/find-jobs-ticino/old-ti-en/'), lastmod: null },
      { loc: job('/cerca-lavoro-ticino/old-ti/'), lastmod: null },
      { loc: job('/cerca-lavoro-berna/recent/'), lastmod: '2026-10-20' },
    ], day0);
    return l;
  };

  it('bootstrap backlog: newest lastmod first, then Ticino, then the Italian URL', () => {
    const plan = planSubmissions(seeded(), { today: day0, max: 10 });
    expect(plan.map((p) => p.url)).toEqual([
      job('/cerca-lavoro-berna/recent/'),
      job('/cerca-lavoro-ticino/old-ti/'),
      job('/en/find-jobs-ticino/old-ti-en/'),
      job('/cerca-lavoro-zurigo/old-zh/'),
    ]);
    expect(plan.every((p) => p.tier === 'backlog' && p.type === 'URL_UPDATED')).toBe(true);
    expect(backlogRank(job('/cerca-lavoro-ticino/x/'))).toBeLessThan(backlogRank(job('/cerca-lavoro-zurigo/x/')));
  });

  it('new and priority precede the backlog, and deletions run last', () => {
    const l = seeded();
    const day1 = '2026-10-25';
    observeSitemap(l, [
      { loc: job('/cerca-lavoro-zurigo/old-zh/'), lastmod: null },
      { loc: job('/en/find-jobs-ticino/old-ti-en/'), lastmod: null },
      { loc: job('/cerca-lavoro-berna/recent/'), lastmod: '2026-10-20' },
      { loc: job('/cerca-lavoro-vaud/brand-new/'), lastmod: '2026-10-25' },
    ], day1); // old-ti left the sitemaps
    const plan = planSubmissions(l, { today: day1, max: 10, priority: [job('/cerca-lavoro-zurigo/old-zh/'), job('/not/in/ledger/')] });
    expect(plan.map((p) => [p.tier, p.type, p.url])).toEqual([
      ['new', 'URL_UPDATED', job('/cerca-lavoro-vaud/brand-new/')],
      ['priority', 'URL_UPDATED', job('/cerca-lavoro-zurigo/old-zh/')],
      ['backlog', 'URL_UPDATED', job('/cerca-lavoro-berna/recent/')],
      ['backlog', 'URL_UPDATED', job('/en/find-jobs-ticino/old-ti-en/')],
      ['delete', 'URL_DELETED', job('/cerca-lavoro-ticino/old-ti/')],
    ]);
    // A priority URL that is not an active sitemap job is never sent.
    expect(plan.some((p) => p.url === job('/not/in/ledger/'))).toBe(false);
    // Each URL appears once.
    expect(new Set(plan.map((p) => p.url)).size).toBe(plan.length);
  });

  it('every expired job is planned once as URL_DELETED after the backlog', () => {
    const l = createLedger(day0);
    const many = Array.from({ length: 40 }, (_, i) => ({ loc: job(`/cerca-lavoro-ticino/gone-${i}/`), lastmod: null }));
    observeSitemap(l, [...many, { loc: job('/cerca-lavoro-ticino/still-here/'), lastmod: '2026-10-01' }], day0);
    observeSitemap(l, [{ loc: job('/cerca-lavoro-ticino/still-here/'), lastmod: '2026-10-01' }], '2026-10-25');
    const plan = planSubmissions(l, { today: '2026-10-25', max: 20 });
    expect(plan[0]).toMatchObject({ tier: 'backlog', url: job('/cerca-lavoro-ticino/still-here/') });
    expect(plan.slice(1)).toHaveLength(40);
    expect(plan.slice(1).every((p) => p.type === 'URL_DELETED')).toBe(true);
    for (const item of plan.slice(1)) recordOutcome(l, item, 'sent', '2026-10-25');
    expect(planSubmissions(l, { today: '2026-10-26', max: 20 }).some((p) => p.type === 'URL_DELETED')).toBe(false);
  });

  it('new = never notified and posted in the last 24h; preferred new jobs are ordered by lastmod', () => {
    const l = createLedger(day0);
    observeSitemap(l, [
      { loc: job('/cerca-lavoro-ticino/old/'), lastmod: '2026-10-20' },
    ], day0);
    const day1 = '2026-10-25';
    observeSitemap(l, [
      { loc: job('/cerca-lavoro-ticino/old/'), lastmod: '2026-10-20' },
      { loc: job('/en/find-jobs-ticino/fresh-ti/'), lastmod: '2026-10-25' },
      { loc: job('/cerca-lavoro-zurigo/fresh-zh/'), lastmod: '2026-10-24' },
      { loc: job('/cerca-lavoro-ticino/fresh-ti/'), lastmod: '2026-10-25' },
      // Posted 4 days ago, published late: still never seen by Google → new.
      { loc: job('/cerca-lavoro-berna/late/'), lastmod: '2026-10-21' },
    ], day1);
    const plan = planSubmissions(l, { today: day1, max: 10 });
    expect(plan.filter((p) => p.tier === 'new').map((p) => p.url)).toEqual([
      // Same group, same day: the Italian page goes first.
      job('/cerca-lavoro-ticino/fresh-ti/'),
      job('/en/find-jobs-ticino/fresh-ti/'),
      job('/cerca-lavoro-zurigo/fresh-zh/'),
      job('/cerca-lavoro-berna/late/'),
    ]);
    expect(plan.find((p) => p.url === job('/cerca-lavoro-ticino/old/'))?.tier).toBe('backlog');
  });

  it('re-notifies a monitored URL after the priority cooldown, but not before', () => {
    const l = seeded();
    for (const item of planSubmissions(l, { today: day0, max: 10 })) recordOutcome(l, item, 'sent', day0);
    expect(countDedupSkipped(l)).toBe(4);
    const beforeCooldown = '2026-10-26';
    expect(planSubmissions(l, {
      today: beforeCooldown,
      max: 10,
      priority: [job('/cerca-lavoro-zurigo/old-zh/')],
    })).toEqual([]);
    const due = '2026-10-27';
    expect(planSubmissions(l, {
      today: due,
      max: 10,
      priority: [job('/cerca-lavoro-zurigo/old-zh/')],
    })).toEqual([{
      url: job('/cerca-lavoro-zurigo/old-zh/'),
      type: 'URL_UPDATED',
      tier: 'priority',
    }]);
    expect(countDedupSkipped(l, {
      today: due,
      priority: [job('/cerca-lavoro-zurigo/old-zh/')],
    })).toBe(3);
    expect(PRIORITY_RESUBMIT_DAYS).toBe(3);
  });

  it('does not re-send what was sent, re-sends what the sitemap says changed', () => {
    const l = seeded();
    const sent = planSubmissions(l, { today: day0, max: 10 });
    for (const item of sent) recordOutcome(l, item, 'sent', day0);
    expect(spentOn(l, day0)).toBe(4);
    expect(planSubmissions(l, { today: day0, max: 10 })).toEqual([]);
    observeSitemap(l, [
      { loc: job('/cerca-lavoro-zurigo/old-zh/'), lastmod: null },
      { loc: job('/en/find-jobs-ticino/old-ti-en/'), lastmod: null },
      { loc: job('/cerca-lavoro-ticino/old-ti/'), lastmod: null },
      { loc: job('/cerca-lavoro-berna/recent/'), lastmod: '2026-10-26' },
    ], '2026-10-26');
    expect(planSubmissions(l, { today: '2026-10-26', max: 10 }).map((p) => [p.tier, p.url]))
      .toEqual([['updated', job('/cerca-lavoro-berna/recent/')]]);
  });

  it('a URL that failed the live JobPosting check waits before being retried', () => {
    const l = seeded();
    const [first] = planSubmissions(l, { today: day0, max: 1 });
    recordOutcome(l, first, 'not-job', day0);
    expect(planSubmissions(l, { today: '2026-10-26', max: 10 }).map((p) => p.url)).not.toContain(first.url);
    expect(planSubmissions(l, { today: '2026-11-01', max: 10 }).map((p) => p.url)).toContain(first.url);
  });

  it('a transient live-check failure leaves the URL plannable on the next run', () => {
    const l = seeded();
    const [first] = planSubmissions(l, { today: day0, max: 1 });
    recordOutcome(l, first, 'transient', day0);
    expect(l.urls[first.url].n).toBeUndefined();
    expect(planSubmissions(l, { today: day0, max: 10 }).map((p) => p.url)).toContain(first.url);
  });

  it('returns nothing without budget', () => {
    expect(planSubmissions(seeded(), { today: day0, max: 0 })).toEqual([]);
  });
});

describe('planSubmissions — new jobs first, one URL per job', () => {
  const day0 = '2026-12-01';
  const today = '2026-12-04';
  /** A job in four locales sharing the Italian URL as identity, as the sitemap hreflang gives it. */
  const fourLocales = (slug: string, lastmod: string, itSection = 'cerca-lavoro-ticino') => {
    const it = job(`/${itSection}/${slug}/`);
    return [
      it,
      job(`/en/find-jobs-ticino/${slug}-en/`),
      job(`/de/jobs-im-tessin/${slug}-de/`),
      job(`/fr/trouver-emploi-tessin/${slug}-fr/`),
    ].map((loc) => ({ loc, lastmod, group: it }));
  };
  type Entry = { loc: string; lastmod: string | null; group?: string; sourceLang?: string };
  /** `known` were already in the sitemaps on the day the ledger was created, so only their lastmod can make them new. */
  const seed = (entries: Entry[], known: Entry[] = []) => {
    const l = createLedger(day0);
    observeSitemap(l, known, day0);
    observeSitemap(l, [...known, ...entries], today);
    return { l, groups: buildJobGroups([...known, ...entries]) };
  };

  it('reads the job identity from the hreflang x-default of a sitemap block', () => {
    const xml = `<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"><url>
      <loc>${S}/de/jobs-im-tessin/a-de/</loc>
      <xhtml:link rel="alternate" hreflang="it" href="${S}/cerca-lavoro-ticino/a/" />
      <xhtml:link rel="alternate" hreflang="de" href="${S}/de/jobs-im-tessin/a-de/" />
      <xhtml:link rel="alternate" hreflang="x-default" href="${S}/cerca-lavoro-ticino/a/" />
      <lastmod>2026-12-03</lastmod></url><url><loc>${S}/cerca-lavoro-ticino/b/</loc></url></urlset>`;
    expect(parseSitemapUrlset(xml)).toEqual([
      { loc: `${S}/de/jobs-im-tessin/a-de/`, lastmod: '2026-12-03', group: `${S}/cerca-lavoro-ticino/a/` },
      { loc: `${S}/cerca-lavoro-ticino/b/`, lastmod: null },
    ]);
    expect(urlLocale(`${S}/de/jobs-im-tessin/a-de/`)).toBe('de');
    expect(urlLocale(`${S}/cerca-lavoro-ticino/a/`)).toBe('it');
  });

  it('ranks new jobs by canton demand and impressed title phrases before date, never by "has an Italian page"', () => {
    const ti = job('/cerca-lavoro-ticino/cuoco/');
    const grDe = job('/de/jobs-in-graubunden/fachkraft/');
    const grIt = job('/cerca-lavoro-grigioni/operaio/');
    const vd = job('/fr/trouver-emploi-vaud/infirmier/');
    const zhDe = job('/de/jobs-in-zurich/ingenieur/');
    const zhIt = job('/cerca-lavoro-zurigo/ingegnere/');
    const demanded = job('/en/find-jobs-zurich/senior-data-analyst/');
    // Two jobs whose Italian page only the dataset knows: the listed page is the one to send.
    const rest = job('/de/jobs-in-zurich/hauswart/');
    const datasetIt = job('/cerca-lavoro-zurigo/custode/');
    const grRest = job('/de/jobs-in-graubunden/maurer/');
    const datasetGrIt = job('/cerca-lavoro-grigioni/muratore/');
    const entries = [
      { loc: rest, lastmod: '2026-12-02', group: datasetIt, sourceLang: 'de' },
      { loc: datasetIt, lastmod: '2026-12-02', group: datasetIt, sourceLang: 'de' },
      { loc: grRest, lastmod: '2026-12-02', group: datasetGrIt, sourceLang: 'de' },
      { loc: datasetGrIt, lastmod: '2026-12-02', group: datasetGrIt, sourceLang: 'de' },
      { loc: zhDe, lastmod: today, group: zhIt, sourceLang: 'de' },
      { loc: zhIt, lastmod: today, group: zhIt, sourceLang: 'de' },
      { loc: demanded, lastmod: '2026-12-03' },
      { loc: vd, lastmod: '2026-12-02' },
      { loc: grDe, lastmod: '2026-12-02', group: grIt, sourceLang: 'de' },
      { loc: grIt, lastmod: '2026-12-02', group: grIt, sourceLang: 'de' },
      { loc: ti, lastmod: '2026-12-03' },
    ];
    const l = createLedger(day0);
    const datasetOnly = new Set([datasetIt, datasetGrIt]);
    observeSitemap(l, entries, today, { datasetOnly });
    const groups = buildJobGroups(entries, datasetOnly);
    const newValueCounts = [0, 0, 0, 0];
    const hasDemand = buildJobDemand({ gsc: { queries: {
      'vacancy dáta analyst': { imp: 5 },
      'jobs zurich ingenieur': { imp: 0 },
    } } });
    const newItems = planSubmissions(l, { today, max: 10, groups, hasDemand, newValueCounts })
      .filter((item) => item.tier === 'new');
    expect(newItems.map(({ url, valueGroup }) => [url, valueGroup])).toEqual([
      [ti, 1], [grIt, 1], [grRest, 1], [demanded, 2], [vd, 2], [zhDe, 3], [rest, 3],
    ]);
    expect(newValueCounts).toEqual([3, 2, 2, 0]);
    // Without the demand file only the canton counts, then the date.
    expect(planSubmissions(l, { today, max: 10, groups }).filter((item) => item.tier === 'new').map((item) => item.url))
      .toEqual([ti, grIt, grRest, vd, zhDe, demanded, rest]);
  });

  it('knows the section of every canton with demand in every language', () => {
    const { cantons } = JSON.parse(fs.readFileSync('data/canton-url-slugs.json', 'utf8'));
    const prefix = { it: 'cerca-lavoro-', en: 'en/find-jobs-', de: 'de/jobs-in-', fr: 'fr/trouver-emploi-' } as const;
    const groupOf = (canton: string, locale: keyof typeof prefix) => {
      const lead = locale === 'de' && cantons[canton].dePrefix ? `de/${cantons[canton].dePrefix}` : prefix[locale];
      return newJobValueGroup([job(`/${lead}${cantons[canton][locale]}/x/`)], () => false);
    };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(['TI', 'GR'].map((canton) => groupOf(canton, locale)), locale).toEqual([1, 1]);
      expect(['VS', 'VD', 'GE', 'FR'].map((canton) => groupOf(canton, locale)), locale).toEqual([2, 2, 2, 2]);
      expect(['ZH', 'BE', 'LU'].map((canton) => groupOf(canton, locale)), locale).toEqual([3, 3, 3]);
    }
  });

  it('puts known staffing agencies outside Ticino in the final new-job value group', () => {
    const loc = job('/cerca-lavoro-zurigo/agency-job/');
    const entries = [{ loc, lastmod: today, group: loc, id: 'agency-job-id', company: 'Careerplus AG' }];
    const ledger = createLedger(day0);
    observeSitemap(ledger, entries, today);
    const plan = planSubmissions(ledger, {
      today, max: 10, groups: buildJobGroups(entries), newValueCounts: [0, 0, 0, 0],
    });
    expect(plan[0]).toMatchObject({ url: loc, tier: 'new', valueGroup: 4 });
    expect(newJobValueGroup([job('/cerca-lavoro-ticino/agency-job/')], () => false, 'Careerplus AG')).toBe(1);
  });

  it('a new job costs one request: the Italian URL, never its three alternates', () => {
    const { l, groups } = seed([...fourLocales('one', '2026-12-04'), ...fourLocales('two', '2026-12-03', 'cerca-lavoro-zurigo')]);
    const plan = planSubmissions(l, { today, max: 50, groups });
    const newTier = plan.filter((p) => p.tier === 'new');
    expect(newTier.map((p) => p.url)).toEqual([job('/cerca-lavoro-ticino/one/'), job('/cerca-lavoro-zurigo/two/')]);
    // The other locales wait at the very end, as backlog, and only if quota is left.
    expect(plan.slice(2).every((p) => p.tier === 'backlog' && urlLocale(p.url) !== 'it')).toBe(true);
    expect(plan).toHaveLength(8);
  });

  it('once the job was notified, its other locales are covered: not new, not re-sent, behind the backlog of other jobs', () => {
    const { l, groups } = seed(fourLocales('one', '2026-12-04'), [{ loc: job('/cerca-lavoro-berna/old/'), lastmod: '2026-11-01' }]);
    const [first] = planSubmissions(l, { today, max: 10, groups });
    recordOutcome(l, first, 'sent', today);
    const next = planSubmissions(l, { today, max: 10, groups });
    expect(next.some((p) => p.tier === 'new')).toBe(false);
    expect(next.map((p) => p.url)[0]).toBe(job('/cerca-lavoro-berna/old/'));
    // The ledger spent exactly one request on the job.
    expect(spentOn(l, today)).toBe(1);
    // A later update of the sitemap re-sends only the URL that was sent.
    observeSitemap(l, fourLocales('one', '2026-12-05'), '2026-12-05');
    expect(planSubmissions(l, { today: '2026-12-05', max: 10, groups }).filter((p) => p.tier === 'updated').map((p) => p.url))
      .toEqual([job('/cerca-lavoro-ticino/one/')]);
  });

  it('a job whose Italian URL fails the live check is notified through the next locale', () => {
    const { l, groups } = seed(fourLocales('one', '2026-12-04'));
    const [first] = planSubmissions(l, { today, max: 10, groups });
    recordOutcome(l, first, 'not-job', today);
    expect(planSubmissions(l, { today, max: 10, groups }).find((p) => p.tier === 'new')?.url)
      .toBe(job('/en/find-jobs-ticino/one-en/'));
  });

  it('notifies the Italian page in Ticino and Grisons, the source language elsewhere', () => {
    const chosen = (section: Record<string, string>, sourceLang: string, listed: string[] = ['it', 'en', 'de', 'fr']) => {
      const group = job(`/${section.it}/one/`);
      const entries = Object.entries(section).map(([locale, path]) => ({ loc: job(`/${path}/one/`), lastmod: '2026-12-04', group, sourceLang, locale }))
        .filter((e) => listed.includes(e.locale));
      const { l } = seed(entries);
      const url = planSubmissions(l, { today, max: 10, groups: buildJobGroups(entries, new Set()) }).find((p) => p.tier === 'new')?.url;
      return url && urlLocale(url);
    };
    const ti = { it: 'cerca-lavoro-ticino', en: 'en/find-jobs-ticino', de: 'de/jobs-im-tessin', fr: 'fr/trouver-emploi-tessin' };
    const gr = { it: 'cerca-lavoro-grigioni', en: 'en/find-jobs-grisons', de: 'de/jobs-in-graubunden', fr: 'fr/trouver-emploi-grisons' };
    const zh = { it: 'cerca-lavoro-zurigo', en: 'en/find-jobs-zurich', de: 'de/jobs-in-zurich', fr: 'fr/trouver-emploi-zurich' };
    expect(['de', 'en', 'it', 'xx'].map((lang) => chosen(ti, lang))).toEqual(['it', 'it', 'it', 'it']);
    expect(chosen(gr, 'de')).toBe('it');
    expect(['de', 'en', 'fr', 'xx'].map((lang) => chosen(zh, lang))).toEqual(['de', 'en', 'fr', 'it']);
    // The Italian page is not listed yet (translation pending): the language it was written in.
    expect(chosen(ti, 'de', ['en', 'de'])).toBe('de');
  });

  it('a job stays new for 72 hours, then falls to the backlog', () => {
    expect(NEW_JOB_DAYS).toBe(3);
    const { l, groups } = seed([], [{ loc: job('/cerca-lavoro-ticino/x/'), lastmod: '2026-12-01' }, { loc: job('/cerca-lavoro-ticino/y/'), lastmod: '2026-11-30' }]);
    const plan = planSubmissions(l, { today, max: 10, groups });
    expect(plan.map((p) => [p.tier, p.url])).toEqual([
      ['new', job('/cerca-lavoro-ticino/x/')],
      ['backlog', job('/cerca-lavoro-ticino/y/')],
    ]);
  });

  it('new jobs beat the priority queue, which keeps its reserved share', () => {
    expect(PRIORITY_RESERVE_SHARE).toBe(0.2);
    const news = Array.from({ length: 30 }, (_, i) => ({ loc: job(`/cerca-lavoro-ticino/n-${i}/`), lastmod: '2026-12-04' }));
    const prio = Array.from({ length: 12 }, (_, i) => ({ loc: job(`/cerca-lavoro-zurigo/p-${i}/`), lastmod: '2026-10-01' }));
    const { l, groups } = seed([...news, ...prio]);
    const plan = planSubmissions(l, { today, max: 10, groups, priority: prio.map((p) => p.loc) });
    const firstTen = plan.slice(0, 10);
    expect(firstTen.filter((p) => p.tier === 'new')).toHaveLength(8);
    expect(firstTen.filter((p) => p.tier === 'priority')).toHaveLength(2);
    expect(firstTen.slice(0, 8).every((p) => p.tier === 'new')).toBe(true);
    // A small post-publish run (15) still reserves 3 and serves the new jobs of that publish first.
    const small = planSubmissions(l, { today, max: 15, groups, priority: prio.map((p) => p.loc) });
    expect(small.slice(0, 12).every((p) => p.tier === 'new')).toBe(true);
    expect(small.slice(12, 15).every((p) => p.tier === 'priority')).toBe(true);
    // Without priority URLs nothing is held back.
    expect(planSubmissions(l, { today, max: 10, groups }).slice(0, 10).every((p) => p.tier === 'new')).toBe(true);
  });

  it('a job chosen as new is not chosen again through its priority or updated URLs', () => {
    const entries = fourLocales('one', '2026-12-04');
    const { l, groups } = seed(entries);
    const enUrl = job('/en/find-jobs-ticino/one-en/');
    const plan = planSubmissions(l, { today, max: 10, groups, priority: [enUrl] });
    expect(plan.filter((p) => p.tier !== 'backlog').map((p) => [p.tier, p.url])).toEqual([['new', job('/cerca-lavoro-ticino/one/')]]);
    // Two priority URLs of the same job are one request, too.
    const two = planSubmissions(l, { today, max: 10, groups, priority: [enUrl, job('/de/jobs-im-tessin/one-de/')] });
    expect(two.filter((p) => p.tier === 'priority')).toHaveLength(0);
  });

  it('a job whose locales were all sent and all changed is re-sent once', () => {
    const { l, groups } = seed(fourLocales('one', '2026-12-04'));
    for (const e of fourLocales('one', '2026-12-04').slice(0, 2)) recordOutcome(l, { url: e.loc, type: 'URL_UPDATED' }, 'sent', '2026-12-02');
    const later = '2026-12-06';
    observeSitemap(l, fourLocales('one', '2026-12-05'), later);
    const plan = planSubmissions(l, { today: later, max: 10, groups });
    expect(plan.filter((p) => p.tier === 'updated')).toHaveLength(1);
  });

  it('a priority URL alone, when its job is not new, is one priority request', () => {
    const { l, groups } = seed([], fourLocales('old', '2026-10-01'));
    const plan = planSubmissions(l, { today, max: 10, groups, priority: [job('/en/find-jobs-ticino/old-en/'), job('/fr/trouver-emploi-tessin/old-fr/')] });
    expect(plan.filter((p) => p.tier === 'priority').map((p) => p.url)).toEqual([job('/en/find-jobs-ticino/old-en/')]);
  });

  it('a listed Italian URL is preferred even without group metadata', () => {
    const l = createLedger(day0);
    const entries = [
      { loc: job('/en/find-jobs-zurich/x/'), lastmod: '2026-12-04' },
      { loc: job('/cerca-lavoro-zurigo/x/'), lastmod: '2026-12-04' },
    ];
    observeSitemap(l, entries, today);
    const plan = planSubmissions(l, { today, max: 1, groups: new Map() });
    expect(plan[0]).toMatchObject({ tier: 'new', url: job('/cerca-lavoro-zurigo/x/') });
  });

  it('an expired job still served as 200 is never notified as deleted', () => {
    const { l } = seed([{ loc: job('/cerca-lavoro-ticino/expired/'), lastmod: '2026-11-01' }]);
    const later = '2026-12-10';
    observeSitemap(l, [], later); // the P1 policy dropped it from the sitemaps
    const plan = planSubmissions(l, { today: later, max: 10 });
    expect(plan).toEqual([{ url: job('/cerca-lavoro-ticino/expired/'), type: 'URL_DELETED', tier: 'delete' }]);
    // The live check the script runs before every publish refuses it: the page is 200 and indexable.
    expect(judgeLive('URL_DELETED', { status: 200, html: '<html><script>{"@type":"JobPosting"}</script></html>' })).toBe('still-live');
    recordOutcome(l, plan[0], 'still-live', later);
    expect(planSubmissions(l, { today: later, max: 10 })).toEqual([]);
  });
});

describe('Indexing notification cohorts and Googlebot observations', () => {
  const today = '2026-12-04';
  const day0 = '2026-12-01';
  const locales = (slug: string) => {
    const group = job(`/cerca-lavoro-zurigo/${slug}/`);
    return [
      { loc: group, lastmod: today, group },
      { loc: job(`/en/find-jobs-zurich/${slug}-en/`), lastmod: today, group },
      { loc: job(`/de/jobs-in-zurich/${slug}-de/`), lastmod: today, group },
      { loc: job(`/fr/trouver-emploi-zurich/${slug}-fr/`), lastmod: today, group, sourceLang: 'fr' },
    ];
  };
  const findId = (predicate: (id: string) => boolean) => {
    for (let i = 0; i < 100_000; i += 1) {
      const candidate = `s1-5-id-${i}`;
      if (predicate(candidate)) return candidate;
    }
    throw new Error('No deterministic cohort fixture found.');
  };
  const addIdentity = (entries: Array<{ loc: string; lastmod: string; group: string; sourceLang?: string }>, id: string) =>
    entries.map((entry) => ({ ...entry, id }));

  it('keeps the Italian page eligible when the fresh-links holdout excludes alternate locales', () => {
    const id = findId((candidate) => {
      const bucket = linkBucket(candidate, FRESH_LINKS_SALT);
      return bucket >= 80 && bucket < 90 && linkBucket(candidate, NOTIFY_SALT) < 90;
    });
    const entries = addIdentity(locales('fresh-holdout'), id);
    const ledger = createLedger(day0);
    observeSitemap(ledger, entries, today);
    const stats = { outsideGroup: 0, missingId: 0, alreadyRead: 0 };

    const plan = planSubmissions(ledger, {
      today, max: 1, groups: buildJobGroups(entries), freshPercent: 80, filterStats: stats,
    });

    expect(plan.map((item) => item.url)).toEqual([entries[0].loc]);
    expect(stats).toMatchObject({ outsideGroup: 3, missingId: 0 });
  });

  it('keeps the 80 cohort filter inactive at 0 and 100 and counts missing alternate ids at 80', () => {
    const eligibleId = findId((candidate) => linkBucket(candidate, NOTIFY_SALT) < 90);
    const withId = addIdentity(locales('rollout'), eligibleId);
    for (const freshPercent of [0, 100]) {
      const ledger = createLedger(day0);
      observeSitemap(ledger, withId, today);
      const stats = { outsideGroup: 0, missingId: 0, alreadyRead: 0 };
      const plan = planSubmissions(ledger, {
        today, max: 10, groups: buildJobGroups(withId), freshPercent, filterStats: stats,
      });
      expect(plan).toHaveLength(4);
      expect(stats).toMatchObject({ outsideGroup: 0, missingId: 0 });
    }

    const missing = withId.map((entry, index) => index === 0 ? entry : ({
      loc: entry.loc, lastmod: entry.lastmod, group: entry.group, sourceLang: entry.sourceLang,
    }));
    const ledger = createLedger(day0);
    observeSitemap(ledger, missing, today);
    const stats = { outsideGroup: 0, missingId: 0, alreadyRead: 0 };
    const plan = planSubmissions(ledger, {
      today, max: 1, groups: buildJobGroups(missing), freshPercent: 80, filterStats: stats,
    });
    expect(plan.map((item) => item.url)).toEqual([missing[0].loc]);
    expect(stats).toMatchObject({ outsideGroup: 0, missingId: 3 });
  });

  it('never applies the notification cohort to URL_DELETED', () => {
    const id = findId((candidate) => linkBucket(candidate, NOTIFY_SALT) >= 90);
    const entries = addIdentity(locales('notify-holdout'), id);
    const ledger = createLedger(day0);
    observeSitemap(ledger, entries, today);
    observeSitemap(ledger, [], today);

    expect(planSubmissions(ledger, {
      today, max: 10, groups: buildJobGroups(entries), freshPercent: 80,
    }).map(({ type }) => type)).toEqual(Array(4).fill('URL_DELETED'));
  });

  it('skips a read selected locale without falling through, but sends when modified after the read', () => {
    const entries = addIdentity(locales('read-check'), 'read-check-id');
    const groups = buildJobGroups(entries, new Set());
    const french = entries[3].loc;
    const ledger = createLedger(day0);
    observeSitemap(ledger, entries, today);
    ledger.urls[french].r = today;
    const skipped = { outsideGroup: 0, missingId: 0, alreadyRead: 0 };

    expect(planSubmissions(ledger, { today, max: 10, groups, useGooglebotReads: true, filterStats: skipped })).toEqual([]);
    expect(skipped.alreadyRead).toBe(1);

    ledger.urls[french].r = '2026-12-03';
    const changed = planSubmissions(ledger, { today, max: 1, groups, useGooglebotReads: true });
    expect(changed[0]).toMatchObject({ url: french, tier: 'new' });
  });

  it('keeps a due priority URL that was already notified and skips stale updates already read', () => {
    const entries = addIdentity(locales('priority-read'), 'priority-read-id');
    const groups = buildJobGroups(entries, new Set());
    const french = entries[3].loc;
    const ledger = createLedger(day0);
    observeSitemap(ledger, entries, today);
    ledger.urls[french].s = '2026-12-01';
    ledger.urls[french].m = '2026-12-02';
    ledger.urls[french].r = today;

    const priorityPlan = planSubmissions(ledger, {
      today, max: 10, groups, priority: [french], useGooglebotReads: true,
    });
    expect(priorityPlan[0]).toEqual({ url: french, type: 'URL_UPDATED', tier: 'priority' });
    expect(planSubmissions(ledger, { today, max: 10, groups, useGooglebotReads: true })).toEqual([]);
    expect(planSubmissions(ledger, { today, max: 10, groups, useGooglebotReads: false })[0]).toEqual({
      url: french, type: 'URL_UPDATED', tier: 'updated',
    });
  });

  it('applies a complete observation atomically to ledger URLs only', () => {
    const url = job('/cerca-lavoro-zurigo/existing/');
    const ledger = createLedger(day0);
    observeSitemap(ledger, [{ loc: url, lastmod: today }], today);
    const readThrough = '2026-12-04T12:00:00.000Z';
    const readAt = '2026-12-04T11:59:59.999Z';

    expect(applyGooglebotReads(ledger, [
      { path: '/cerca-lavoro-zurigo/existing/', readAt },
      { path: '/not-in-ledger/', readAt },
    ], readThrough)).toBe(1);
    expect(ledger.urls[url].r).toBe(today);
    expect(ledger.readThrough).toBe(readThrough);

    const untouched = createLedger(day0);
    observeSitemap(untouched, [{ loc: url, lastmod: today }], today);
    expect(() => applyGooglebotReads(untouched, [
      { path: '/cerca-lavoro-zurigo/existing/', readAt },
      { path: 'broken', readAt },
    ], readThrough)).toThrow(/incomplete Googlebot path row/);
    expect(untouched.urls[url].r).toBeUndefined();
    expect(untouched.readThrough).toBeUndefined();
  });
});

describe('judgeLive — never notify a non-job page, never delete a live one', () => {
  const jobHtml = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting"}</script>';

  it('reads noindex from quoted, single-quoted and unquoted minified meta tags, in any attribute order', () => {
    for (const tag of NOINDEX_TRUE) expect(hasRobotsNoindex(tag), tag).toBe(true);
    for (const tag of NOINDEX_FALSE) expect(hasRobotsNoindex(tag), tag).toBe(false);
    expect(judgeLive('URL_DELETED', { status: 200, html: '<meta name=robots content=noindex/>' })).toBe('still-live');
    expect(judgeLive('URL_UPDATED', { status: 200, html: '<meta name=robots content="noindex&NewLine;">' })).toBe('not-job');
  });

  it('the live minified noindex page (2026-12-04) is not a job to notify and is a verified delete', () => {
    const html = '<!doctype html><meta name=robots content=noindex,follow><script type=application/ld+json>{"@type":"JobPosting"}</script>';
    expect(judgeLive('URL_UPDATED', { status: 200, html })).toBe('not-job');
    expect(judgeLive('URL_DELETED', { status: 200, html })).toBe('ok');
    const indexable = '<meta name="robots" content="index, follow, max-snippet:-1"><script>{"@type":"JobPosting"}</script>';
    expect(judgeLive('URL_UPDATED', { status: 200, html: indexable })).toBe('ok');
    expect(judgeLive('URL_DELETED', { status: 200, html: indexable })).toBe('still-live');
  });
  it('URL_UPDATED only for 200 + JobPosting + indexable', () => {
    expect(judgeLive('URL_UPDATED', { status: 200, html: jobHtml })).toBe('ok');
    expect(judgeLive('URL_UPDATED', { status: 200, html: '<h1>Lavori OSS in Ticino</h1>' })).toBe('not-job');
    expect(judgeLive('URL_UPDATED', { status: 200, html: `<meta name="robots" content="noindex,follow">${jobHtml}` })).toBe('not-job');
    expect(judgeLive('URL_UPDATED', { status: 301 })).toBe('not-job');
  });
  it('429/5xx at the edge is transient, not a verdict on the page', () => {
    expect(judgeLive('URL_UPDATED', { status: 503 })).toBe('transient');
    expect(judgeLive('URL_UPDATED', { status: 429 })).toBe('transient');
    expect(judgeLive('URL_DELETED', { status: 502 })).toBe('transient');
  });

  it('URL_DELETED only for 404/410 or noindex', () => {
    expect(judgeLive('URL_DELETED', { status: 404 })).toBe('ok');
    expect(judgeLive('URL_DELETED', { status: 410 })).toBe('ok');
    expect(judgeLive('URL_DELETED', { status: 200, html: '<meta name="robots" content="noindex">' })).toBe('ok');
    expect(judgeLive('URL_DELETED', { status: 200, html: '<p>Annuncio scaduto</p>' })).toBe('still-live');
    expect(judgeLive('URL_DELETED', { status: 301 })).toBe('still-live');
  });
});

describe('submit-google-indexing-jobs CLI', () => {
  it('clamps --max to the daily job budget', () => {
    expect(parseArgs(['--max', '9999']).max).toBe(DAILY_BUDGET);
    expect(parseArgs([]).max).toBe(15);
    expect(parseArgs(['--max', '130', '--priority-file', '/tmp/p.json', '--dry-run'])).toMatchObject({ max: 130, priorityFile: '/tmp/p.json', dryRun: true });
  });

  it('the first run of the quota day takes the large share, later runs the small one, never past the budget', () => {
    // monitor-gsc-seo.yml: 200 quota - 60 reserved for post-publish top-ups.
    const args = parseArgs(['--max', '15', '--max-first-run', '140']);
    const afterReserve = new Date('2026-12-28T13:00:00.000Z');
    expect(runBudgetFor(args, 0, afterReserve)).toBe(140);
    expect(runBudgetFor(args, 140, afterReserve)).toBe(15);
    expect(runBudgetFor(args, DAILY_BUDGET - 1, afterReserve)).toBe(1);
    expect(runBudgetFor(args, DAILY_BUDGET, afterReserve)).toBe(0);
    expect(parseArgs(['--max-first-run', '2000']).maxFirstRun).toBe(DAILY_BUDGET);
  });

  it('reserves 60 requests before 05:00 in Los Angeles at the 09Z, 13Z and 02Z boundaries', () => {
    const previous = process.env.INDEXING_API_TOPUP_RESERVE;
    process.env.INDEXING_API_TOPUP_RESERVE = '60';
    try {
      const args = parseArgs(['--max', '200', '--max-first-run', '200']);
      expect(runBudgetFor(args, 0, new Date('2026-12-28T09:00:00.000Z'))).toBe(140); // 01:00 PT
      expect(runBudgetFor(args, 130, new Date('2026-12-28T09:00:00.000Z'))).toBe(10);
      expect(runBudgetFor(args, 0, new Date('2026-12-28T13:00:00.000Z'))).toBe(200); // 05:00 PT
      expect(runBudgetFor(args, 0, new Date('2026-12-28T02:00:00.000Z'))).toBe(200); // 18:00 PT
    } finally {
      if (previous === undefined) delete process.env.INDEXING_API_TOPUP_RESERVE;
      else process.env.INDEXING_API_TOPUP_RESERVE = previous;
    }
  });

  it('reads only the next contiguous UTC hours and caps a stale checkpoint to 72 hours', () => {
    const now = new Date('2026-12-28T09:34:00.000Z');
    expect(googlebotReadWindow(null, now)).toEqual({
      since: '2026-12-25T09:00:00.000Z', until: '2026-12-28T09:00:00.000Z',
    });
    expect(googlebotReadWindow('2026-12-28T07:00:00.000Z', now)).toEqual({
      since: '2026-12-28T07:00:00.000Z', until: '2026-12-28T09:00:00.000Z',
    });
    expect(googlebotReadWindow('2026-12-20T09:00:00.000Z', now)?.since).toBe('2026-12-25T09:00:00.000Z');
    expect(googlebotReadWindow('2026-12-28T09:00:00.000Z', now)).toBeNull();
  });

  it('an explicit --max 0 is a hard cap, even on the first run of the quota day', () => {
    expect(runBudgetFor({ max: 0, maxFirstRun: 140 }, 0)).toBe(0);
    expect(runBudgetFor(parseArgs(['--max', '0', '--max-first-run', '140']), 0)).toBe(0);
  });

  it('reports sent, read and cohort skips, dedup and quota left', () => {
    const r = formatRunReport({
      outcome: 'Done', byTier: { new: 12, delete: 3 }, dedupSkipped: 143, liveSkipped: 2,
      alreadyReadSkipped: 5, outsideGroupSkipped: 6, missingIdSkipped: 7, failed: 1, spent: 70, today: '2026-11-10',
    });
    expect(r.line).toContain('sent 15 (new=12 delete=3 priority=0 updated=0 backlog=0)');
    expect(r.line).toContain('skipped 143 for dedup');
    expect(r.line).toContain('5 because Googlebot already read the page; excluded 6 by cohort + 7 alternate-language URL(s) without a job id');
    expect(r.line).toContain(`quota 70/${DAILY_BUDGET} used, ${DAILY_BUDGET - 70} left`);
    expect(r.table.join('\n')).toContain(`| 12 | 3 | 0 | 0 | 0 | 143 | 2 | 5 | 6 | 7 | 1 | 70/${DAILY_BUDGET} | ${DAILY_BUDGET - 70} |`);
  });
});

/**
 * Differential oracle: a spec-conformant parser (parse5, scripting enabled like
 * Googlebot). `parse5` is a test-only devDependency: scripts/lib must not import
 * it (the submitter job runs without `npm ci`).
 */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
function oracleMetas(html: string): Array<Map<string, string>> {
  const out: Array<Map<string, string>> = [];
  const walk = (node: any) => {
    // `template.content` is a separate fragment and is not in childNodes: never entered.
    for (const child of node.childNodes ?? []) {
      if (child.tagName === 'meta' && child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        out.push(new Map<string, string>(child.attrs.map((a: any) => [a.name, a.value])));
      }
      walk(child);
    }
  };
  walk(parse(html, { scriptingEnabled: true }));
  return out;
}
function oracleNoindex(html: string): boolean {
  return oracleMetas(html).some((attrs) => {
    const name = asciiLower(attrs.get('name') ?? '');
    if (name !== 'robots' && name !== 'googlebot') return false;
    return asciiLower(attrs.get('content') ?? '').split(/[\t\n\f\r ,]+/).some((d) => d === 'noindex' || d === 'none');
  });
}

const CONTAINERS: Array<[string, (p: string) => string]> = [
  ['none', (p) => p],
  ['comment', (p) => `<!-- ${p} -->`],
  ['unclosed comment', (p) => `<!-- ${p}`],
  ['script', (p) => `<script>${p}</script>`],
  ['style', (p) => `<style>${p}</style>`],
  ['textarea', (p) => `<textarea>${p}</textarea>`],
  ['title', (p) => `<title>${p}</title>`],
  ['noscript', (p) => `<body><noscript>${p}</noscript>`],
  ['template', (p) => `<template>${p}</template>`],
  ['select', (p) => `<select>${p}</select>`],
  ['plaintext', (p) => `<plaintext>${p}`],
  ['svg', (p) => `<svg>${p}</svg>`],
  ['math', (p) => `<math>${p}</math>`],
  ['bogus ?', (p) => `<?x ${p}`],
  ['bogus !', (p) => `<!x ${p}`],
  ['end tag', (p) => `</p x="${p.replace(/"/g, "'")}">`],
];
const ENCODINGS = [
  'noindex', 'no&#105ndex', 'no&#105;ndex', 'no&#x69ndex', 'no&#x69;ndex', 'noindex&NewLine;',
  'index&Tab;noindex', 'index&comma;noindex', 'index,&nbsp;noindex', 'index,&ampnoindex',
];
const FORMS: Array<[string, (v: string) => string]> = [
  ['double quotes', (v) => `<meta name=robots content="${v}">`],
  ['single quotes', (v) => `<meta name=robots content='${v}'>`],
  ['unquoted', (v) => `<meta name=robots content=${v}>`],
  ['trailing slash', (v) => `<meta name=robots content=${v}/>`],
  ['repeated attribute (first wins)', (v) => `<meta name=robots content=index content="${v}">`],
  ['repeated attribute, noindex first', (v) => `<meta content="${v}" name=robots content=index>`],
  ['> inside quotes', (v) => `<meta name=robots data-x="a>b" content="${v}">`],
];

describe('hasRobotsNoindex against a spec-conformant parser (parse5)', () => {
  it('agrees with parse5 on every fixture of the noindex lists', () => {
    for (const html of [...NOINDEX_TRUE, ...NOINDEX_FALSE]) expect(hasRobotsNoindex(html), html).toBe(oracleNoindex(html));
  });

  it('agrees with parse5 on containers x value encodings x tag forms; foreign content may only err on the safe side', () => {
    const divergences: string[] = [];
    let total = 0;
    let safeSide = 0;
    for (const [container, wrap] of CONTAINERS) {
      for (const encoding of ENCODINGS) {
        for (const [form, build] of FORMS) {
          const html = wrap(build(encoding));
          const actual = hasRobotsNoindex(html);
          const expected = oracleNoindex(html);
          total++;
          if (actual === expected) continue;
          if ((container === 'svg' || container === 'math') && actual === false && expected === true) { safeSide++; continue; }
          divergences.push(`${container} | ${form} | ${encoding}: impl=${actual} parse5=${expected} :: ${html}`);
        }
      }
    }
    expect(total).toBeGreaterThan(1000);
    expect(total).toBeLessThan(4000);
    expect(divergences).toEqual([]);
    expect(safeSide).toBeGreaterThanOrEqual(0);
  });

  it('foreign content is the one declared divergence: an HTML integration point is a false negative, never a false positive', () => {
    const html = '<svg><foreignObject><meta name=robots content=noindex></foreignObject></svg>';
    expect(oracleNoindex(html)).toBe(true);
    expect(hasRobotsNoindex(html)).toBe(false);
  });

  it('decodes every vendored ASCII named reference like parse5, with and without the semicolon', () => {
    const value = (v: string) => oracleMetas(`<meta content="${v}">`)[0].get('content');
    expect(Object.keys(ASCII_NAMED_REFS).length).toBeGreaterThan(40);
    for (const [key, ascii] of Object.entries(ASCII_NAMED_REFS)) {
      if (key.endsWith(';')) {
        expect(decodeHtmlText(`&${key}`), key).toBe(ascii);
        expect(value(`&${key}`), key).toBe(ascii);
      } else {
        // Legacy name: decoded without `;` unless an alphanumeric or `=` follows (inside an attribute).
        expect(decodeHtmlText(`&${key} `), key).toBe(`${ascii} `);
        expect(value(`&${key} `), key).toBe(`${ascii} `);
        expect(decodeHtmlText(`&${key}x`), key).toBe(`&${key}x`);
        expect(value(`&${key}x`), key).toBe(`&${key}x`);
        expect(decodeHtmlText(`&${key}=`), key).toBe(`&${key}=`);
        expect(value(`&${key}=`), key).toBe(`&${key}=`);
      }
    }
  });
});

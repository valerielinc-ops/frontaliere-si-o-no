import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOME_NEW_JOBS_ID,
  HOME_NEW_JOBS_LIMIT,
  applyHomeNewJobsBlock,
  homeRecencyHubHref,
  renderHomeNewJobsBlock,
  selectHomeNewJobs,
} from '../build-plugins/shared/homeNewJobs';
import { homeIndexPath, homeNewJobsPlugin, patchHomeFile } from '../build-plugins/homeNewJobsPlugin';
import {
  resolveStaticPagesFlushed,
  setHomeNewJobsBlocks,
} from '../build-plugins/shared/buildSignals';

const BASE = 'https://frontaliereticino.ch';
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

type Job = Record<string, unknown>;
const job = (slug: string, seenHoursAgo: number | null, extra: Job = {}): Job => ({
  id: slug,
  slug,
  title: `Titolo ${slug}`,
  company: `Azienda ${slug}`,
  location: 'Lugano',
  ...(seenHoursAgo === null ? {} : { firstSeenAt: hoursAgo(seenHoursAgo) }),
  ...extra,
});

const select = (jobs: Job[], admitted: (slug: string) => boolean = () => true, extra = {}) =>
  selectHomeNewJobs({
    jobs,
    hrefFor: (j) => (admitted(String(j.slug)) ? `${BASE}/cerca-lavoro-ticino/${j.slug}/` : null),
    titleFor: (j) => String(j.title),
    baseUrl: BASE,
    ...extra,
  });

describe('selectHomeNewJobs', () => {
  it('orders by firstSeenAt, newest first, and ignores jobs without a usable timestamp', () => {
    const jobs = [
      job('b', 5),
      job('a', 1),
      job('senza-data', null),
      job('data-rotta', null, { firstSeenAt: 'ieri sera' }),
      job('futuro', null, { firstSeenAt: hoursAgo(-48) }),
      job('c', 9),
    ];
    expect(select(jobs).map((j) => j.href)).toEqual([
      '/cerca-lavoro-ticino/a/',
      '/cerca-lavoro-ticino/b/',
      '/cerca-lavoro-ticino/c/',
    ]);
  });

  it('rejects any firstSeenAt later than now, even by a few minutes', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const jobs = [
      job('passato', null, { firstSeenAt: '2026-12-04T11:00:00Z' }),
      job('tra-poco', null, { firstSeenAt: '2026-12-04T12:00:01Z' }),
      job('mezz-ora-avanti', null, { firstSeenAt: '2026-12-04T12:30:00Z' }),
      job('adesso', null, { firstSeenAt: '2026-12-04T12:00:00Z' }),
    ];
    expect(select(jobs, () => true, { now }).map((j) => j.href)).toEqual([
      '/cerca-lavoro-ticino/adesso/',
      '/cerca-lavoro-ticino/passato/',
    ]);
  });

  it('breaks firstSeenAt ties deterministically, independent of input order', () => {
    const same = '2026-12-04T10:00:00Z';
    const jobs = [
      job('c', null, { firstSeenAt: same }),
      job('a', null, { firstSeenAt: same }),
      job('b', null, { firstSeenAt: same }),
    ];
    const forward = select(jobs).map((j) => j.href);
    const backward = select([...jobs].reverse()).map((j) => j.href);
    expect(forward).toEqual(['/cerca-lavoro-ticino/a/', '/cerca-lavoro-ticino/b/', '/cerca-lavoro-ticino/c/']);
    expect(backward).toEqual(forward);
  });

  it('does not use the publication date: only firstSeenAt counts', () => {
    const jobs = [
      job('vecchio-ma-nuovo-per-noi', 1, { datePosted: hoursAgo(24 * 40), postingDateSource: 'reported' }),
      job('pubblicato-oggi-visto-ieri', 30, { datePosted: hoursAgo(1), postingDateSource: 'reported' }),
    ];
    expect(select(jobs)[0].href).toBe('/cerca-lavoro-ticino/vecchio-ma-nuovo-per-noi/');
  });

  it('keeps only the jobs the active-detail registry admits (no noindex/bridge targets)', () => {
    const jobs = [job('ok', 5), job('noindex', 1), job('ok2', 8)];
    expect(select(jobs, (slug) => slug !== 'noindex').map((j) => j.href)).toEqual([
      '/cerca-lavoro-ticino/ok/',
      '/cerca-lavoro-ticino/ok2/',
    ]);
  });

  it('caps the block at 10, and at 2 per employer', () => {
    const jobs = Array.from({ length: 30 }, (_, i) => job(`j${i}`, i + 1, { company: i < 6 ? 'Stessa SA' : `Altra ${i}` }));
    const picked = select(jobs);
    expect(HOME_NEW_JOBS_LIMIT).toBe(10);
    expect(picked).toHaveLength(10);
    expect(picked.filter((j) => j.company === 'Stessa SA')).toHaveLength(2);
    expect(picked[0].href).toBe('/cerca-lavoro-ticino/j0/');
  });

  it('links a canonical URL once and always with the trailing slash', () => {
    const jobs = [job('uguale', 1), job('uguale', 2, { id: 'altro' })];
    const picked = selectHomeNewJobs({
      jobs,
      hrefFor: () => `${BASE}/cerca-lavoro-ticino/uguale`,
      titleFor: (j) => String(j.title),
      baseUrl: BASE,
    });
    expect(picked.map((j) => j.href)).toEqual(['/cerca-lavoro-ticino/uguale/']);
  });
});

describe('renderHomeNewJobsBlock', () => {
  const jobs = [
    { title: 'Cuoco & pizzaiolo', company: 'Rossi "SA"', location: 'Locarno', href: '/cerca-lavoro-ticino/cuoco/' },
    { title: 'Operatore', company: '', location: '', href: '/cerca-lavoro-berna/operatore/' },
  ];

  it.each(LOCALES)('%s: heading, job links and a link to the recency hub of the locale', (locale) => {
    const html = renderHomeNewJobsBlock({ locale, jobs });
    expect(html).toContain(`id="${HOME_NEW_JOBS_ID}"`);
    expect(html).toContain('<h2 class="hp-discovery-heading"');
    expect(html).toContain('href="/cerca-lavoro-ticino/cuoco/"');
    expect(html).toContain('href="/cerca-lavoro-berna/operatore/"');
    expect(html).toContain(`href="${homeRecencyHubHref(locale)}"`);
    expect((html.match(/<a /g) || []).length).toBe(jobs.length + 1);
    for (const href of [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])) {
      expect(href.startsWith('/') && href.endsWith('/'), href).toBe(true);
    }
  });

  it('the recency hub href is the canonical one in the four locales', () => {
    expect(LOCALES.map(homeRecencyHubHref)).toEqual([
      '/cerca-lavoro-ticino/ultimi-3-giorni/',
      '/en/find-jobs-ticino/last-3-days/',
      '/de/jobs-im-tessin/letzte-3-tage/',
      '/fr/trouver-emploi-tessin/derniers-3-jours/',
    ]);
  });

  it('the label never claims a publication date', () => {
    const headings = LOCALES.map((locale) => /<h2[^>]*>([^<]+)<\/h2>/.exec(renderHomeNewJobsBlock({ locale, jobs }))![1]);
    expect(headings[0]).toBe('Appena aggiunti sul sito');
    for (const html of LOCALES.map((locale) => renderHomeNewJobsBlock({ locale, jobs }))) {
      expect(html).not.toMatch(/pubblicat|published|veröffentlicht|publié|oggi|today|heute|aujourd/i);
    }
  });

  it('escapes crawler-sourced text and uses no inline colour', () => {
    const html = renderHomeNewJobsBlock({ locale: 'it', jobs });
    expect(html).toContain('Cuoco &amp; pizzaiolo');
    expect(html).toContain('Rossi &quot;SA&quot;');
    expect(html).not.toContain(' style=');
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('renders nothing without a linkable job, never an empty heading', () => {
    expect(renderHomeNewJobsBlock({ locale: 'it', jobs: [] })).toBe('');
  });
});

describe('applyHomeNewJobsBlock', () => {
  const block = renderHomeNewJobsBlock({
    locale: 'it',
    jobs: [{ title: 'T', company: 'C', location: 'L', href: '/cerca-lavoro-ticino/t/' }],
  });
  const page = '<html><body><div id="root"></div><section class="homepage-discovery" id="homepage-discovery"><nav class="homepage-language-switch" id="hp-lang-switch"><a href="/">IT</a></nav><aside id="hp-directory-hubs"><a href="/x/">x</a></aside></section><aside id="hp-seo-block">seo</aside></body></html>';

  it('inserts right after the language switch, inside the discovery section', () => {
    const { html, outcome } = applyHomeNewJobsBlock(page, block);
    expect(outcome).toBe('inserted');
    expect(html.indexOf('</nav>')).toBeLessThan(html.indexOf(HOME_NEW_JOBS_ID));
    expect(html.indexOf(HOME_NEW_JOBS_ID)).toBeLessThan(html.indexOf('hp-directory-hubs'));
    expect(html.indexOf(HOME_NEW_JOBS_ID)).toBeLessThan(html.indexOf('</section>'));
    // Below the calculator root: never ahead of it.
    expect(html.indexOf('id="root"')).toBeLessThan(html.indexOf(HOME_NEW_JOBS_ID));
  });

  it('is idempotent and replaces a stale block instead of duplicating it', () => {
    const once = applyHomeNewJobsBlock(page, block).html;
    expect(applyHomeNewJobsBlock(once, block)).toEqual({ html: once, outcome: 'unchanged' });
    const newer = block.replace('/cerca-lavoro-ticino/t/', '/cerca-lavoro-ticino/nuovo/');
    const replaced = applyHomeNewJobsBlock(once, newer);
    expect(replaced.outcome).toBe('replaced');
    expect(replaced.html.match(new RegExp(`id="${HOME_NEW_JOBS_ID}"`, 'g'))).toHaveLength(1);
    expect(replaced.html).not.toContain('/cerca-lavoro-ticino/t/');
  });

  it('an empty block removes a stale one', () => {
    const once = applyHomeNewJobsBlock(page, block).html;
    const cleared = applyHomeNewJobsBlock(once, '');
    expect(cleared.outcome).toBe('cleared');
    expect(cleared.html).not.toContain(HOME_NEW_JOBS_ID);
  });

  it('reports no-anchor when the homepage has no discovery section', () => {
    expect(applyHomeNewJobsBlock('<html><body></body></html>', block).outcome).toBe('no-anchor');
  });

  it('without a language switch it goes right after the section opening', () => {
    const bare = '<html><body><section id="homepage-discovery"><aside id="hp-directory-hubs"></aside></section></body></html>';
    const { html, outcome } = applyHomeNewJobsBlock(bare, block);
    expect(outcome).toBe('inserted');
    expect(html.indexOf(HOME_NEW_JOBS_ID)).toBeLessThan(html.indexOf('hp-directory-hubs'));
  });
});

describe('homeNewJobsPlugin', () => {
  let root: string;
  const shell = (label: string) => `<html><body><div id="root">${label}</div><section class="homepage-discovery" id="homepage-discovery"><nav id="hp-lang-switch"></nav></section></body></html>`;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'home-new-jobs-'));
    for (const locale of LOCALES) {
      const file = homeIndexPath(path.join(root, 'dist'), locale);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, shell(locale));
    }
    resolveStaticPagesFlushed();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    setHomeNewJobsBlocks(null);
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const run = () => (homeNewJobsPlugin(root) as unknown as { closeBundle(this: unknown): Promise<void> }).closeBundle.call({});
  const read = (locale: (typeof LOCALES)[number]) => fs.readFileSync(homeIndexPath(path.join(root, 'dist'), locale), 'utf8');

  it('patches the four homepage roots with their own locale block', async () => {
    setHomeNewJobsBlocks(Object.fromEntries(LOCALES.map((locale) => [
      locale,
      renderHomeNewJobsBlock({ locale, jobs: [{ title: `T-${locale}`, company: 'C', location: 'L', href: `/x/${locale}/` }] }),
    ])));
    await run();
    for (const locale of LOCALES) {
      expect(read(locale)).toContain(`T-${locale}`);
      expect(read(locale).match(new RegExp(`id="${HOME_NEW_JOBS_ID}"`, 'g'))).toHaveLength(1);
    }
  });

  it('with no producer block (FAST_BUILD / no registry) the homepage is left untouched', async () => {
    setHomeNewJobsBlocks(null);
    await run();
    for (const locale of LOCALES) expect(read(locale)).toBe(shell(locale));
  });

  it('fails the build when an emitted homepage lacks the discovery section', async () => {
    fs.writeFileSync(homeIndexPath(path.join(root, 'dist'), 'en'), '<html><body>no rail</body></html>');
    setHomeNewJobsBlocks(Object.fromEntries(LOCALES.map((locale) => [
      locale,
      renderHomeNewJobsBlock({ locale, jobs: [{ title: 'T', company: 'C', location: 'L', href: '/x/' }] }),
    ])));
    await expect(run()).rejects.toThrow(/en=no-anchor/);
  });

  it('patchHomeFile reports a missing file', () => {
    expect(patchHomeFile(path.join(root, 'nope.html'), 'x')).toBe('missing-file');
  });
});

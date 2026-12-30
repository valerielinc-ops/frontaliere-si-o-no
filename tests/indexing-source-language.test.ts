// @vitest-environment node
/**
 * Indexing API: a job is notified in the language it was written in from its
 * first publish, and the shared counter only holds real requests.
 *
 * The published dataset gives that language, but it moves with a full publish.
 * On 2026-12-22 it stood still until 16:00 UTC: the jobs of the fast lane were
 * in the sitemaps without a known language and 84 German offers were notified
 * through their Italian page, although the German one was listed, 200 and
 * self-canonical.
 */
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applySourceUrls,
  buildJobGroups,
  createLedger,
  observeSitemap,
  planSubmissions,
  quotaDayKey,
} from '../scripts/lib/indexing-jobs-planner.mjs';
import { fastPublishPriority, readPriorityFile } from '../scripts/lib/indexing-priority-file.mjs';
import { main } from '../scripts/submit-google-indexing-jobs.js';

const S = 'https://frontaliereticino.ch';
const SECTIONS = {
  bern: { it: 'cerca-lavoro-berna', en: 'en/find-jobs-bern', de: 'de/jobs-in-bern', fr: 'fr/trouver-emploi-berne' },
  ticino: { it: 'cerca-lavoro-ticino', en: 'en/find-jobs-ticino', de: 'de/jobs-im-tessin', fr: 'fr/trouver-emploi-tessin' },
};
type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: Locale[] = ['it', 'en', 'de', 'fr'];
const urlOf = (slug: string, locale: Locale, canton: keyof typeof SECTIONS = 'bern') => `${S}/${SECTIONS[canton][locale]}/${slug}-${locale}/`;
/** What the fast lane knows of a published offer: its sitemap entry, Italian page first. */
const sitemapEntry = (slug: string, canton: keyof typeof SECTIONS = 'bern') => ({
  id: slug,
  loc: urlOf(slug, 'it', canton),
  variants: (['en', 'de', 'fr'] as const).map((locale) => ({ locale, loc: urlOf(slug, locale, canton) })),
});

describe('source language of a job the dataset does not know yet', () => {
  const day0 = '2026-12-20';
  const today = '2026-12-22';
  const entriesOf = (slug: string, canton: keyof typeof SECTIONS = 'bern', sourceLang?: string) => LOCALES.map((locale) => ({
    loc: urlOf(slug, locale, canton), lastmod: '2026-12-21', group: urlOf(slug, 'it', canton), ...(sourceLang ? { sourceLang } : {}),
  }));
  const planned = (ledger: ReturnType<typeof createLedger>, entries: ReturnType<typeof entriesOf>, tier: string, priority: string[] = [], max = 10) =>
    planSubmissions(ledger, { today, max, priority, groups: buildJobGroups(entries, new Set()) }).filter((p) => p.tier === tier).map((p) => p.url);

  it('the fast publish names the page in the source language of each offer', () => {
    const file = fastPublishPriority(
      [sitemapEntry('a'), sitemapEntry('b'), { id: 'c', loc: urlOf('c', 'it') }],
      [{ id: 'a', job: { sourceLang: 'de' } }, { id: 'b', job: {} }, { id: 'c', job: { sourceLang: 'de' } }],
    );
    expect(file.urls).toHaveLength(9);
    // `b` has no known language; the German page of `c` is not eligible for the sitemap.
    expect(file.sourceUrls).toEqual([urlOf('a', 'de')]);
  });

  it('is remembered by the ledger for the later runs, until the dataset knows the job', () => {
    const ledger = createLedger(day0);
    const first = entriesOf('a');
    observeSitemap(ledger, first, today);
    applySourceUrls(ledger, first, [urlOf('a', 'de')]);
    expect(planned(ledger, first, 'new')).toEqual([urlOf('a', 'de')]);

    // A top-up of the loop clock: no priority file.
    const later = entriesOf('a');
    observeSitemap(ledger, later, today);
    applySourceUrls(ledger, later);
    expect(planned(ledger, later, 'new')).toEqual([urlOf('a', 'de')]);

    const known = entriesOf('a', 'bern', 'fr');
    applySourceUrls(ledger, known);
    expect(planned(ledger, known, 'new')).toEqual([urlOf('a', 'fr')]);
    expect(ledger.urls).toHaveProperty([urlOf('a', 'de')], { f: today, m: '2026-12-21' });
  });

  it('among the pages of one offer in the priority list, the source language wins, the Italian page in Ticino', () => {
    const entries = [...entriesOf('zh', 'bern', 'de'), ...entriesOf('ti', 'ticino', 'de')].map((e) => ({ ...e, lastmod: '2026-10-01' }));
    const ledger = createLedger(today);
    observeSitemap(ledger, entries, today);
    const priority = entries.map((e) => e.loc);
    expect(planned(ledger, entries, 'priority', priority)).toEqual([urlOf('zh', 'de'), urlOf('ti', 'it', 'ticino')]);
    // A single page (the GSC monitor's case) is notified as it is.
    expect(planned(ledger, entries, 'priority', [urlOf('zh', 'en')])).toEqual([urlOf('zh', 'en')]);
  });

  it('a missing or malformed priority file is an empty list', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'indexing-priority-')), 'p.json');
    expect(readPriorityFile(file)).toEqual({ urls: [], sourceUrls: [] });
    fs.writeFileSync(file, '{');
    expect(readPriorityFile(file)).toEqual({ urls: [], sourceUrls: [] });
    fs.writeFileSync(file, JSON.stringify({ date: today, urls: ['u', 1] }));
    expect(readPriorityFile(file)).toEqual({ urls: ['u'], sourceUrls: [] });
  });
});

describe('a whole submitter run', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  /** Runs main() against a fake site and a fake Google that refuses once `accepts` requests were taken. */
  async function run({ slugs, accepts, ledger, priorityFile = null as object | null, max = 200 }: {
    slugs: string[]; accepts: number; ledger: object; priorityFile?: object | null; max?: number;
  }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'indexing-run-'));
    const ledgerPath = path.join(dir, 'ledger.json');
    const priorityPath = path.join(dir, 'priority.json');
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
    if (priorityFile) fs.writeFileSync(priorityPath, JSON.stringify(priorityFile));
    const day = new Date().toISOString().slice(0, 10);
    const sitemap = slugs.map((slug) => LOCALES.map((locale) => `<url><loc>${urlOf(slug, locale)}</loc>`
      + `<xhtml:link rel="alternate" hreflang="x-default" href="${urlOf(slug, 'it')}" /><lastmod>${day}</lastmod></url>`).join('')).join('');
    const page = (url: string) => `<html><head><link rel=canonical href="${url}">`
      + `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', url })}</script>`
      + `<script>window.__JOB_SEED__=${JSON.stringify({ id: 'x' })}</script></head></html>`;
    const accepted: string[] = [];
    let refused = 0;
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', JSON.stringify({
      client_email: 'test@example.invalid',
      private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    }));
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    // Before 05:00 Pacific the submitter keeps a top-up reserve: with it these runs would depend on the hour.
    vi.stubEnv('INDEXING_API_TOPUP_RESERVE', '0');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === `${S}/sitemap.xml`) return new Response(`<loc>${S}/sitemap-jobs.xml</loc>`);
      if (url === `${S}/sitemap-jobs.xml`) return new Response(sitemap);
      if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'test' });
      if (url.includes('urlNotifications/metadata')) return new Response('', { status: 404 });
      if (url.includes('urlNotifications:publish')) {
        if (accepted.length >= accepts) { refused += 1; return new Response('Quota exceeded', { status: 429 }); }
        accepted.push(JSON.parse(String(init.body)).url);
        return Response.json({});
      }
      if (url.startsWith(`${S}/`)) return new Response(page(url));
      return new Response('', { status: 503 }); // the dataset: a full publish has not run yet
    });
    await main(['--max', String(max), '--ledger', ledgerPath, ...(priorityFile ? ['--priority-file', priorityPath] : [])]);
    return { accepted, refused, ledger: JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) };
  }
  const emptyLedger = () => createLedger('2026-12-01');

  it('notifies the German page of a German offer the dataset does not know, also in the next run', async () => {
    const slugs = ['one', 'two'];
    const priorityFile = fastPublishPriority(slugs.map((s) => sitemapEntry(s)), slugs.map((id) => ({ id, job: { sourceLang: 'de' } })));
    const first = await run({ slugs, accepts: 200, ledger: emptyLedger(), priorityFile, max: 1 });
    expect(first.accepted).toEqual([urlOf('one', 'de')]);
    const second = await run({ slugs, accepts: 200, ledger: first.ledger, max: 1 });
    expect(second.accepted).toEqual([urlOf('two', 'de')]);
  });

  it('counts the requests Google refused, not a full day, so a later run uses what is left', async () => {
    const today = quotaDayKey();
    const slugs = ['a', 'b', 'c', 'd', 'e', 'f'];
    const ledger = { ...emptyLedger(), days: { [today]: 186 } };
    const first = await run({ slugs, accepts: 3, ledger });
    expect([first.accepted.length, first.refused]).toEqual([3, 2]);
    expect(first.ledger.days[today]).toBe(191);
    const later = await run({ slugs, accepts: 200, ledger: first.ledger });
    expect(later.accepted.length).toBeGreaterThan(0);
    expect(later.accepted.length).toBeLessThanOrEqual(9);
    expect(later.ledger.days[today]).toBeLessThanOrEqual(200);
  });
});
